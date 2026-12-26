import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import worker, { persistInspectionReport, runScheduledProbe } from '../src/index.js';
import type { Env } from '../src/types.js';

const root = join(__dirname, '..');

function createSqliteAndR2() {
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

  const r2Map = new Map<string, string>();
  const r2 = {
    get: async (key: string) => {
      const raw = r2Map.get(key);
      return raw ? { json: async () => JSON.parse(raw) } : null;
    },
    put: async (key: string, val: string) => {
      r2Map.set(key, val);
    },
  } as unknown as R2Bucket;

  return { db, d1, r2, r2Map };
}

describe('Historical Snapshot R2 Visual Diffing & /llms.txt + /llms-full.txt', () => {
  it('archives R2 payload on scheduled probe drift and serves snapshot tools via /api/servers/:slug/snapshots/:snapId', async () => {
    const { db, d1, r2, r2Map } = createSqliteAndR2();

    // Seed baseline inspection + R2 payload
    const baseReport = {
      id: 'rep_base_1',
      targetDomain: 'compare.ac',
      targetUrl: 'https://compare.ac/api/mcp',
      inspectedAt: '2026-12-26T00:00:00Z',
      score: { grade: 'A' as const, numericalScore: 92, passCount: 4, warnCount: 1, failCount: 0 },
      findings: [],
      hashes: {
        schema_sha256: '1'.repeat(64),
        descriptions_sha256: '2'.repeat(64),
        tool_count: 1,
        calculated_at: '2026-12-26T00:00:00Z',
      },
      tools: [{ name: 'search_units', description: 'v1', inputSchema: { type: 'object' } }],
      tokenCostEstimate: 40,
      generatedArtifacts: {
        mcpServerJson: '{}',
        a2aAgentCardJson: '{}',
        dnsAidRecords: '',
        actionguardJson: '{}',
        githubActionWorkflow: '',
      },
    };
    await r2.put('reports/rep_base_1.json', JSON.stringify(baseReport));
    await persistInspectionReport(d1, baseReport, false);

    // Run scheduled probe that observes a 2nd tool added (schema drift)
    const mockMcpFetch: typeof fetch = async (_input, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      if (!body || init?.method === 'GET') {
        return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (body.method === 'initialize') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              protocolVersion: '2024-11-05',
              capabilities: { tools: {} },
              serverInfo: { name: 'compare-ac', version: '1.3.0' },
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
                { name: 'search_units', description: 'v1', inputSchema: { type: 'object' } },
                { name: 'compare_seer', description: 'v2', inputSchema: { type: 'object' } },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 200 });
    };

    await runScheduledProbe({ actionguard_db: d1, actionguard_evidence: r2 } as Env, undefined, {
      fetchFn: mockMcpFetch,
    });

    // Both baseline and cron-created snapshot payloads are in R2!
    expect(r2Map.size).toBe(2);

    const snaps = db.prepare('SELECT id FROM snapshots ORDER BY rowid ASC').all() as Array<{
      id: string;
    }>;
    expect(snaps).toHaveLength(2);

    const snapRes = await worker.fetch(
      new Request(`https://actionguard.ai/api/servers/compare.ac/snapshots/${snaps[1].id}`),
      { actionguard_db: d1, actionguard_evidence: r2 } as Env,
      {} as ExecutionContext,
    );
    expect(snapRes.status).toBe(200);
    const snapJson = (await snapRes.json()) as {
      domain: string;
      snapshot: { id: string; observed_at: string; created_at: string };
      payloadAvailable: boolean;
      tools: Array<{ name: string }>;
    };
    expect(snapJson.domain).toBe('compare.ac');
    expect(snapJson.snapshot.created_at).toBe(snapJson.snapshot.observed_at);
    expect(snapJson.payloadAvailable).toBe(true);
    expect(snapJson.tools.map((t) => t.name)).toEqual(['search_units', 'compare_seer']);

    // Verify GET /api/servers includes enriched endpoint_url, schema_sha256, and tool_count
    const serversRes = await worker.fetch(
      new Request('https://actionguard.ai/api/servers?q=compare.ac'),
      { actionguard_db: d1, actionguard_evidence: r2 } as Env,
      {} as ExecutionContext,
    );
    expect(serversRes.status).toBe(200);
    const serversJson = (await serversRes.json()) as {
      servers: Array<{
        slug: string;
        endpoint_url?: string;
        schema_sha256?: string;
        tool_count?: number;
      }>;
    };
    expect(serversJson.servers).toHaveLength(1);
    expect(serversJson.servers[0].endpoint_url).toBe('https://compare.ac/api/mcp');
    expect(serversJson.servers[0].tool_count).toBe(2);
    expect(serversJson.servers[0].schema_sha256).toHaveLength(64);

    // Verify GET /diff renders 1-click Live R2 Ecosystem Drifts showcase chip for listed=1 servers
    const diffPageRes = await worker.fetch(
      new Request(
        `https://actionguard.ai/diff?server=compare.ac&from=${snaps[0].id}&to=${snaps[1].id}`,
      ),
      { actionguard_db: d1, actionguard_evidence: r2 } as Env,
      {} as ExecutionContext,
    );
    expect(diffPageRes.status).toBe(200);
    const diffHtml = await diffPageRes.text();
    expect(diffHtml).toContain('value="compare.ac"');
    expect(diffHtml).toContain('Live R2 Ecosystem Drifts:');
    expect(diffHtml).toContain('1→2 tools');
    expect(diffHtml).toContain(snaps[0].id);
    expect(diffHtml).toContain(snaps[1].id);

    db.close();
  });

  it('serves /llms.txt and /llms-full.txt with listed=1 Grade-A servers while excluding hidden owner fleet', async () => {
    const { db, d1 } = createSqliteAndR2();

    await persistInspectionReport(
      d1,
      {
        id: 'rep_pub_a',
        targetDomain: 'alexeysound.ae',
        targetUrl: 'https://alexeysound.ae/mcp',
        inspectedAt: '2026-12-26T00:00:00Z',
        score: { grade: 'A', numericalScore: 95, passCount: 5, warnCount: 0, failCount: 0 },
        findings: [],
        hashes: {
          schema_sha256: 'a'.repeat(64),
          descriptions_sha256: 'b'.repeat(64),
          tool_count: 3,
          calculated_at: '2026-12-26T00:00:00Z',
        },
        tools: [],
        tokenCostEstimate: 50,
        generatedArtifacts: {
          mcpServerJson: '{}',
          a2aAgentCardJson: '{}',
          dnsAidRecords: '',
          actionguardJson: '{}',
          githubActionWorkflow: '',
        },
      },
      false,
    );

    await persistInspectionReport(
      d1,
      {
        id: 'rep_owner_hidden',
        targetDomain: 'mcp.families.care',
        targetUrl: 'https://mcp.families.care/mcp',
        inspectedAt: '2026-12-26T00:00:00Z',
        score: { grade: 'A+', numericalScore: 100, passCount: 5, warnCount: 0, failCount: 0 },
        findings: [],
        hashes: {
          schema_sha256: 'c'.repeat(64),
          descriptions_sha256: 'd'.repeat(64),
          tool_count: 3,
          calculated_at: '2026-12-26T00:00:00Z',
        },
        tools: [],
        tokenCostEstimate: 50,
        generatedArtifacts: {
          mcpServerJson: '{}',
          a2aAgentCardJson: '{}',
          dnsAidRecords: '',
          actionguardJson: '{}',
          githubActionWorkflow: '',
        },
      },
      true,
    );

    const llmsRes = await worker.fetch(
      new Request('https://actionguard.ai/llms.txt'),
      { actionguard_db: d1 } as Env,
      {} as ExecutionContext,
    );
    expect(llmsRes.status).toBe(200);
    const llmsTxt = await llmsRes.text();
    expect(llmsTxt).toContain('1 live-verified');
    expect(llmsTxt).toContain('https://actionguard.ai/mcp');

    const fullRes = await worker.fetch(
      new Request('https://actionguard.ai/llms-full.txt'),
      { actionguard_db: d1 } as Env,
      {} as ExecutionContext,
    );
    expect(fullRes.status).toBe(200);
    const fullTxt = await fullRes.text();
    expect(fullTxt).toContain('alexeysound.ae');
    expect(fullTxt).not.toContain('families.care');

    db.close();
  });
});
