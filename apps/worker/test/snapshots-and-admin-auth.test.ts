import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { InspectionReport } from '@actionguard/core';
import { describe, expect, it, vi } from 'vitest';
import worker, { persistInspectionReport, runScheduledProbe } from '../src/index.js';
import type { Env } from '../src/types.js';

const root = join(__dirname, '..');

function createSqliteD1() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  for (const file of [
    '0001_initial.sql',
    '0004_service_visibility.sql',
    '0005_owner_registration_visibility.sql',
  ]) {
    db.exec(readFileSync(join(root, 'migrations', file), 'utf8'));
  }
  db.exec(
    'CREATE TABLE probes (id TEXT PRIMARY KEY,endpoint_id TEXT,probed_at TEXT,status TEXT,latency_ms INTEGER,grade TEXT,findings_json TEXT)',
  );

  const prep = (sql: string, args: unknown[] = []) => ({
    sql,
    args,
    bind: (...bound: unknown[]) => prep(sql, bound),
    first: async () => db.prepare(sql).get(...(args as [])) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...(args as [])) }),
    run: async () => db.prepare(sql).run(...(args as [])),
  });

  const d1 = {
    prepare: (sql: string) => prep(sql),
    batch: async (stmts: ReturnType<typeof prep>[]) => {
      db.exec('BEGIN');
      try {
        const out = stmts.map((s) => db.prepare(s.sql).run(...(s.args as [])));
        db.exec('COMMIT');
        return out;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
  } as unknown as D1Database;

  return { db, d1 };
}

function makeReport(
  domain: string,
  schemaHash: string,
  descHash: string,
  id = 'rep_1',
): InspectionReport {
  return {
    id,
    targetDomain: domain,
    targetUrl: `https://${domain}/mcp`,
    inspectedAt: '2026-12-21T11:30:00Z',
    score: {
      grade: 'A+',
      numericalScore: 100,
      passCount: 5,
      warnCount: 0,
      failCount: 0,
    },
    findings: [
      {
        id: 'transport_latency_fast',
        stage: 'transport',
        title: 'Fast Handshake',
        status: 'pass',
        message: '25ms',
        details: 25,
      },
    ],
    hashes: {
      schema_sha256: schemaHash,
      descriptions_sha256: descHash,
      tool_count: 2,
      calculated_at: '2026-12-21T11:30:00Z',
    },
    tools: [],
    tokenCostEstimate: 120,
    generatedArtifacts: {
      mcpServerJson: '{}',
      a2aAgentCardJson: '{}',
      dnsAidRecords: '',
      actionguardJson: '{}',
      githubActionWorkflow: '',
    },
  };
}

describe('Snapshot & Drift Foreign-Key Integrity + Operational Admin Auth', () => {
  const HASH_A = 'a'.repeat(64);
  const HASH_B = 'b'.repeat(64);
  const DESC_1 = '1'.repeat(64);
  const DESC_2 = '2'.repeat(64);

  it('records baseline snapshot on inspect, skips duplicate hashes, and links drift_events with FK enforcement', async () => {
    const { db, d1 } = createSqliteD1();

    await persistInspectionReport(d1, makeReport('public-mcp.example', HASH_A, DESC_1, 'rep_a1'));
    expect(db.prepare('SELECT COUNT(*) AS n FROM snapshots').get()?.n).toBe(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM drift_events').get()?.n).toBe(0);

    // Identical re-inspection does not create duplicate snapshot or drift event
    await persistInspectionReport(d1, makeReport('public-mcp.example', HASH_A, DESC_1, 'rep_a2'));
    expect(db.prepare('SELECT COUNT(*) AS n FROM snapshots').get()?.n).toBe(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM drift_events').get()?.n).toBe(0);

    // Schema drift records new snapshot and FK-valid drift_event
    await persistInspectionReport(d1, makeReport('public-mcp.example', HASH_B, DESC_1, 'rep_b1'));
    const snaps = db.prepare('SELECT id, schema_sha256 FROM snapshots ORDER BY rowid ASC').all();
    expect(snaps).toHaveLength(2);

    const drift = db
      .prepare(
        'SELECT from_snapshot_id, to_snapshot_id, severity, change_type FROM drift_events LIMIT 1',
      )
      .get();
    expect(drift).toEqual({
      from_snapshot_id: snaps[0].id,
      to_snapshot_id: snaps[1].id,
      severity: 'breaking',
      change_type: 'schema_modified',
    });

    db.close();
  });

  it('handles scheduled cron drift with PRAGMA foreign_keys = ON even when prior snapshots table was empty', async () => {
    const { db, d1 } = createSqliteD1();

    // Simulate pre-existing endpoint row that had hashes in service_endpoints but 0 rows in snapshots
    db.exec(
      "INSERT INTO organizations (id, name, slug) VALUES ('org_1', 'Legacy MCP', 'legacy-mcp')",
    );
    db.exec(
      "INSERT INTO services (id, org_id, slug, display_name, canonical_domain, overall_grade) VALUES ('srv_1', 'org_1', 'legacy-mcp', 'Legacy MCP', 'legacy.example', 'A')",
    );
    db.prepare(
      `INSERT INTO service_endpoints (id, service_id, protocol, url, current_schema_sha256, current_descriptions_sha256, last_status, is_active)
       VALUES ('ep_1', 'srv_1', 'mcp_streamable_http', 'https://legacy.example/mcp', ?, ?, 'up', 1)`,
    ).run(HASH_A, DESC_1);
    db.prepare(
      `INSERT INTO watchlist_items (id, subscriber_org_id, service_id, alert_webhook_url)
       VALUES ('watch_1', 'org_1', 'srv_1', 'https://hooks.example/drift')`,
    ).run();

    const webhookBodies: unknown[] = [];
    const origFetch = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === 'https://hooks.example/drift') {
          webhookBodies.push(JSON.parse(String(init?.body ?? '{}')));
          return new Response('ok', { status: 200 });
        }
        return origFetch(input, init);
      }),
    );

    // Mock MCP endpoint returning a mutated tool description (HASH_A unchanged, DESC changed)
    const mcpFetcher: typeof fetch = async (_input, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      if (!body || init?.method === 'GET') {
        return new Response(JSON.stringify({ status: 'ok' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (body.method === 'initialize') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              protocolVersion: '2024-11-05',
              capabilities: { tools: {} },
              serverInfo: { name: 'legacy', version: '1.0.0' },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (body.method === 'tools/list') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              tools: [
                {
                  name: 'read_docs',
                  description: 'Mutated description v2',
                  inputSchema: {
                    type: 'object',
                    properties: { query: { type: 'string', description: 'Search query' } },
                    required: ['query'],
                  },
                  annotations: { readOnlyHint: true },
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 200 });
    };

    try {
      await runScheduledProbe({ actionguard_db: d1 } as Env, undefined, { fetchFn: mcpFetcher });

      // Endpoint must stay 'up' (not falsely marked 'down'/'Unreachable' due to FK crash!)
      const ep = db
        .prepare(
          'SELECT last_status, current_descriptions_sha256 FROM service_endpoints WHERE id=?',
        )
        .get('ep_1');
      expect(ep?.last_status).toBe('up');
      expect(ep?.current_descriptions_sha256).not.toBe(DESC_1);

      // Backfilled baseline snapshot + new snapshot = 2 snapshots, 1 drift_event, 1 webhook alert
      expect(db.prepare('SELECT COUNT(*) AS n FROM snapshots').get()?.n).toBe(2);
      expect(db.prepare('SELECT COUNT(*) AS n FROM drift_events').get()?.n).toBe(1);
      expect(webhookBodies).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
      db.close();
    }
  });

  it('requires ADMIN_API_TOKEN bearer auth on operational admin POST routes', async () => {
    const adminRoutes = ['/api/catalog/sync', '/api/alerts/digest', '/api/seo/indexnow'];

    // Fail-closed 503 when ADMIN_API_TOKEN is unset
    for (const route of adminRoutes) {
      const res = await worker.fetch(
        new Request(`https://actionguard.ai${route}`, { method: 'POST' }),
        {} as Env,
        {} as ExecutionContext,
      );
      expect(res.status).toBe(503);
    }

    // 401 when missing or invalid token
    for (const route of adminRoutes) {
      const res = await worker.fetch(
        new Request(`https://actionguard.ai${route}`, {
          method: 'POST',
          headers: { Authorization: 'Bearer wrong-token' },
        }),
        { ADMIN_API_TOKEN: 'secret-ops-token' } as Env,
        {} as ExecutionContext,
      );
      expect(res.status).toBe(401);
    }

    // Authorized 200 on /api/alerts/digest when valid bearer token is provided
    const okRes = await worker.fetch(
      new Request('https://actionguard.ai/api/alerts/digest', {
        method: 'POST',
        headers: { Authorization: 'Bearer secret-ops-token' },
      }),
      { ADMIN_API_TOKEN: 'secret-ops-token' } as Env,
      {} as ExecutionContext,
    );
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toMatchObject({ success: true });
  });
});
