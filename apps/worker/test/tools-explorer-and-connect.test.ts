import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { buildZeroTrustProxyUrl, generateIdeConfig, renderConnectHtml } from '../src/connect-ui.js';
import worker, { persistInspectionReport } from '../src/index.js';
import type { Env } from '../src/types.js';

const root = join(__dirname, '..');

function createSeededD1() {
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
  db.exec(
    readFileSync(join(root, 'migrations', '0007_service_tools_and_latency_backfill.sql'), 'utf8'),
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

describe('/tools Capability Explorer, /servers/:slug Tool Catalog, & Zero-Trust /connect Lock (v1.0.11)', () => {
  it('serves SSR /tools explorer and /servers/:slug tool catalog while hiding listed=0 owner tools', async () => {
    const { db, d1 } = createSeededD1();

    await persistInspectionReport(
      d1,
      {
        id: 'rep_pay_1',
        targetDomain: 'billing.example',
        targetUrl: 'https://billing.example/mcp',
        inspectedAt: '2027-01-01T12:00:00Z',
        score: { grade: 'A+', numericalScore: 98, passCount: 5, warnCount: 0, failCount: 0 },
        findings: [
          {
            id: 'transport_latency_fast',
            stage: 'transport',
            title: 'Handshake Latency',
            status: 'pass',
            message: 'Endpoint responded in 41ms.',
            details: { latencyMs: 41 },
          },
        ],
        hashes: {
          schema_sha256: '9'.repeat(64),
          descriptions_sha256: '8'.repeat(64),
          tool_count: 2,
          calculated_at: '2027-01-01T12:00:00Z',
        },
        tools: [
          {
            name: 'create_invoice',
            description: 'Creates a finalized customer invoice with line items',
            inputSchema: {
              type: 'object',
              properties: { customerId: { type: 'string' }, amountCents: { type: 'number' } },
            },
          },
          {
            name: 'refund_charge',
            description: 'Issues a partial or full payment refund',
            inputSchema: {
              type: 'object',
              properties: { chargeId: { type: 'string' } },
            },
          },
        ],
        tokenCostEstimate: 80,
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
        id: 'rep_hidden_1',
        targetDomain: 'mcp.families.care',
        targetUrl: 'https://mcp.families.care/mcp',
        inspectedAt: '2027-01-01T12:00:00Z',
        score: { grade: 'A+', numericalScore: 100, passCount: 5, warnCount: 0, failCount: 0 },
        findings: [],
        hashes: {
          schema_sha256: '7'.repeat(64),
          descriptions_sha256: '6'.repeat(64),
          tool_count: 1,
          calculated_at: '2027-01-01T12:00:00Z',
        },
        tools: [
          {
            name: 'create_invoice_internal_hidden',
            description: 'Internal owner billing tool',
            inputSchema: { type: 'object', properties: {} },
          },
        ],
        tokenCostEstimate: 40,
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

    // 1. SSR /tools?q=invoice shows public create_invoice + parameter pills + Lock & Connect link, zero owner leak
    const toolsRes = await worker.fetch(
      new Request('https://actionguard.ai/tools?q=invoice'),
      { actionguard_db: d1 } as Env,
      {} as ExecutionContext,
    );
    expect(toolsRes.status).toBe(200);
    const toolsHtml = await toolsRes.text();
    expect(toolsHtml).toContain('MCP Tool Capability Explorer');
    expect(toolsHtml).toContain('create_invoice');
    expect(toolsHtml).toContain('customerId');
    expect(toolsHtml).toContain('amountCents');
    expect(toolsHtml).toContain('/connect/billing.example');
    expect(toolsHtml).not.toContain('create_invoice_internal_hidden');
    expect(toolsHtml).not.toContain('families.care');

    // 2. /servers/billing.example renders the Indexed MCP Tool Catalog card with both tools
    const profileRes = await worker.fetch(
      new Request('https://actionguard.ai/servers/billing.example'),
      { actionguard_db: d1 } as Env,
      {} as ExecutionContext,
    );
    expect(profileRes.status).toBe(200);
    const profileHtml = await profileRes.text();
    expect(profileHtml).toContain('Indexed MCP Tool Catalog (2 tools)');
    expect(profileHtml).toContain('create_invoice');
    expect(profileHtml).toContain('refund_charge');
    expect(profileHtml).toContain('chargeId');

    // 3. /sitemap.xml and /robots.txt expose /tools
    const sitemapRes = await worker.fetch(
      new Request('https://actionguard.ai/sitemap.xml'),
      { actionguard_db: d1 } as Env,
      {} as ExecutionContext,
    );
    expect(await sitemapRes.text()).toContain('<loc>https://actionguard.ai/tools</loc>');

    const robotsRes = await worker.fetch(
      new Request('https://actionguard.ai/robots.txt'),
      { actionguard_db: d1 } as Env,
      {} as ExecutionContext,
    );
    expect(await robotsRes.text()).toContain('Allow: /tools');

    db.close();
  });

  it('generates universal /v1/proxy?target=&pin= configs and Claude Code CLI commands on /connect', () => {
    const svc = {
      slug: 'billing.example',
      name: 'Billing MCP',
      url: 'https://billing.example/mcp',
      pinnedHash: '9'.repeat(64),
    };

    const proxyUrl = buildZeroTrustProxyUrl(svc.url, svc.pinnedHash);
    expect(proxyUrl).toBe(
      `https://actionguard.ai/v1/proxy?target=https%3A%2F%2Fbilling.example%2Fmcp&pin=${'9'.repeat(64)}`,
    );

    const queryLockedClaude = JSON.parse(generateIdeConfig('claude', svc, true, 'query'));
    expect(queryLockedClaude.mcpServers['billing.example'].url).toBe(proxyUrl);
    expect(queryLockedClaude.mcpServers['billing.example'].headers).toBeUndefined();

    const claudeCodeCmd = generateIdeConfig('claude-code', svc, true);
    expect(claudeCodeCmd).toBe(`claude mcp add --transport http billing.example "${proxyUrl}"`);

    const defaultHtml = renderConnectHtml();
    expect(defaultHtml).toContain('actionguard.ai');
    expect(defaultHtml).not.toContain('sequentialthinking.mcp.modelcontextprotocol.io');
    expect(defaultHtml).toContain('Claude Code CLI');
    expect(defaultHtml).toContain('Enable Zero-Trust Schema Lock');
  });
});
