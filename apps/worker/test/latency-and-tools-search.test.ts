import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import worker, { persistInspectionReport } from '../src/index.js';
import { backfillServiceToolsFromR2, extractReportLatencyMs } from '../src/tools-search.js';
import type { Env } from '../src/types.js';

const root = join(__dirname, '..');

function createFullD1AndR2() {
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

describe('Edge Latency Extraction/Backfill, Live Homepage Telemetry, & Capability-Level Tool Search (v1.0.10)', () => {
  it('extracts latencyMs from transport_latency_fast and transport_latency_slow object details and backfills NULL D1 rows via migration 0007', () => {
    expect(
      extractReportLatencyMs({
        findings: [
          {
            id: 'transport_latency_fast',
            stage: 'transport',
            title: 'Handshake Latency',
            status: 'pass',
            message: 'Endpoint responded in 142ms.',
            details: { latencyMs: 142 },
          },
        ],
      }),
    ).toBe(142);

    expect(
      extractReportLatencyMs({
        findings: [
          {
            id: 'transport_latency_slow',
            stage: 'transport',
            title: 'High Handshake Latency',
            status: 'warn',
            message: 'Initial handshake took 1380ms.',
            details: { latencyMs: 1380 },
          },
        ],
      }),
    ).toBe(1380);

    const { db } = createFullD1AndR2();
    db.exec("INSERT INTO organizations (id, name, slug) VALUES ('org_1', 'Test Org', 'test-org')");
    db.exec(
      "INSERT INTO services (id, org_id, slug, display_name, canonical_domain, overall_grade, listed) VALUES ('srv_1', 'org_1', 'weather.example', 'Weather MCP', 'weather.example', 'A', 1)",
    );
    db.exec(
      "INSERT INTO service_endpoints (id, service_id, protocol, url, last_status, last_latency_ms) VALUES ('ep_1', 'srv_1', 'mcp_streamable_http', 'https://weather.example/mcp', 'up', NULL)",
    );
    db.prepare(
      "INSERT INTO probes (id, endpoint_id, probed_at, status, latency_ms, grade, findings_json) VALUES ('prb_1', 'ep_1', '2026-12-31 10:00:00', 'up', NULL, 'A', ?)",
    ).run(
      JSON.stringify([
        {
          id: 'transport_latency_fast',
          stage: 'transport',
          title: 'Handshake Latency',
          status: 'pass',
          message: 'Endpoint responded in 89ms.',
          details: { latencyMs: 89 },
        },
      ]),
    );

    // Apply migration 0007 and verify historical NULL latency rows are backfilled
    db.exec(
      readFileSync(join(root, 'migrations/0007_service_tools_and_latency_backfill.sql'), 'utf8'),
    );

    const probeRow = db.prepare('SELECT latency_ms FROM probes WHERE id = ?').get('prb_1') as {
      latency_ms: number;
    };
    const epRow = db
      .prepare('SELECT last_latency_ms FROM service_endpoints WHERE id = ?')
      .get('ep_1') as { last_latency_ms: number };
    expect(probeRow.latency_ms).toBe(89);
    expect(epRow.last_latency_ms).toBe(89);

    db.close();
  });

  it('indexes tools on inspection & R2 backfill, serves GET /api/tools + actionguard_search_tools + live homepage stats, and hides listed=0 owner tools', async () => {
    const { db, d1, r2 } = createFullD1AndR2();
    db.exec(
      readFileSync(join(root, 'migrations/0007_service_tools_and_latency_backfill.sql'), 'utf8'),
    );

    const publicReport = {
      id: 'rep_weather_1',
      targetDomain: 'weather.example',
      targetUrl: 'https://weather.example/mcp',
      inspectedAt: '2026-12-31T12:00:00Z',
      score: { grade: 'A' as const, numericalScore: 96, passCount: 5, warnCount: 0, failCount: 0 },
      findings: [
        {
          id: 'transport_latency_fast',
          stage: 'transport' as const,
          title: 'Handshake Latency',
          status: 'pass' as const,
          message: 'Endpoint responded in 64ms.',
          details: { latencyMs: 64 },
        },
      ],
      hashes: {
        schema_sha256: 'e'.repeat(64),
        descriptions_sha256: 'f'.repeat(64),
        tool_count: 1,
        calculated_at: '2026-12-31T12:00:00Z',
      },
      tools: [
        {
          name: 'get_forecast',
          description: 'Fetch 7-day hyperlocal meteorological forecast by latitude and longitude',
          inputSchema: {
            type: 'object',
            properties: { lat: { type: 'number' }, lon: { type: 'number' } },
          },
        },
      ],
      tokenCostEstimate: 55,
      generatedArtifacts: {
        mcpServerJson: '{}',
        a2aAgentCardJson: '{}',
        dnsAidRecords: '',
        actionguardJson: '{}',
        githubActionWorkflow: '',
      },
    };

    const hiddenOwnerReport = {
      ...publicReport,
      id: 'rep_hidden_owner_1',
      targetDomain: 'mcp.families.care',
      targetUrl: 'https://mcp.families.care/mcp',
      tools: [
        {
          name: 'get_forecast_internal_owner',
          description: 'Hidden owner fleet meteorological tool',
          inputSchema: { type: 'object', properties: { region: { type: 'string' } } },
        },
      ],
    };

    await r2.put('reports/rep_weather_1.json', JSON.stringify(publicReport));
    await persistInspectionReport(d1, publicReport, false);
    await persistInspectionReport(d1, hiddenOwnerReport, true);

    // Clear service_tools once to also verify R2 backfill restores it cleanly
    db.exec("DELETE FROM service_tools WHERE tool_name = 'get_forecast'");
    const backfillRes = await backfillServiceToolsFromR2({
      actionguard_db: d1,
      actionguard_evidence: r2,
    } as Env);
    expect(backfillRes.indexedEndpoints).toBe(1);
    expect(backfillRes.indexedTools).toBe(1);

    // 1. GET /api/tools?q=meteorological returns public tool with latency_ms=64 & never leaks owner tool
    const apiRes = await worker.fetch(
      new Request('https://actionguard.ai/api/tools?q=meteorological'),
      { actionguard_db: d1, actionguard_evidence: r2 } as Env,
      {} as ExecutionContext,
    );
    expect(apiRes.status).toBe(200);
    const apiJson = (await apiRes.json()) as {
      totalTools: number;
      filteredCount: number;
      tools: Array<{
        tool_name: string;
        param_names: string;
        server: { slug: string; latency_ms: number; schema_sha256: string };
      }>;
    };
    expect(apiJson.filteredCount).toBe(1);
    expect(apiJson.tools[0].tool_name).toBe('get_forecast');
    expect(apiJson.tools[0].param_names).toBe('lat, lon');
    expect(apiJson.tools[0].server.slug).toBe('weather.example');
    expect(apiJson.tools[0].server.latency_ms).toBe(64);
    expect(apiJson.tools[0].server.schema_sha256).toBe('e'.repeat(64));

    // 2. POST /mcp tools/call actionguard_search_tools
    const mcpRes = await worker.fetch(
      new Request('https://actionguard.ai/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 99,
          method: 'tools/call',
          params: { name: 'actionguard_search_tools', arguments: { query: 'forecast' } },
        }),
      }),
      { actionguard_db: d1, actionguard_evidence: r2 } as Env,
      {} as ExecutionContext,
    );
    expect(mcpRes.status).toBe(200);
    const mcpJson = (await mcpRes.json()) as {
      result: { content: Array<{ text: string }> };
    };
    const mcpPayload = JSON.parse(mcpJson.result.content[0].text) as {
      filteredCount: number;
      tools: Array<{ tool_name: string }>;
    };
    expect(mcpPayload.filteredCount).toBe(1);
    expect(mcpPayload.tools.map((t) => t.tool_name)).toEqual(['get_forecast']);

    // 3. GET / renders live homepage stats (1 Verified MCP Server • 1 Indexed Tools • 64ms Avg Edge TTFB) with zero owner leak
    const homeRes = await worker.fetch(
      new Request('https://actionguard.ai/'),
      { actionguard_db: d1, actionguard_evidence: r2 } as Env,
      {} as ExecutionContext,
    );
    expect(homeRes.status).toBe(200);
    const homeHtml = await homeRes.text();
    expect(homeHtml).toContain('1 Verified MCP Servers');
    expect(homeHtml).toContain('1 Indexed Tools');
    expect(homeHtml).toContain('64ms Avg Edge TTFB');
    expect(homeHtml).not.toContain('families.care');

    db.close();
  });
});
