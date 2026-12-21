import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { InspectionReport } from '@actionguard/core';
import { describe, expect, it } from 'vitest';
import { extractVerifiedCandidate, syncCrawlerCatalog } from '../src/crawler.js';
import worker, { persistInspectionReport } from '../src/index.js';
import { queryRecentListedDrifts } from '../src/status-ui.js';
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

describe('Official MCP Registry Importer & Public Feed/Status Truthfulness', () => {
  it('filters out fabricated, local, template, and owner-fleet registry candidates', () => {
    expect(
      extractVerifiedCandidate({
        server: {
          name: 'fake/linear',
          remotes: [
            { type: 'streamable-http', url: 'https://linear.mcp.modelcontextprotocol.io/mcp' },
          ],
        },
      }),
    ).toBeNull();

    expect(
      extractVerifiedCandidate({
        server: {
          name: 'owner/care',
          remotes: [{ type: 'streamable-http', url: 'https://mcp.families.care/mcp' }],
        },
      }),
    ).toBeNull();

    expect(
      extractVerifiedCandidate({
        server: {
          name: 'local/dev',
          remotes: [{ type: 'streamable-http', url: 'https://localhost:8443/mcp' }],
        },
      }),
    ).toBeNull();

    expect(
      extractVerifiedCandidate({
        server: {
          name: 'tmpl/tenant',
          remotes: [{ type: 'streamable-http', url: 'https://{tenant}.vendor.com/mcp' }],
        },
      }),
    ).toBeNull();

    const valid = extractVerifiedCandidate({
      server: {
        name: 'ac.tandem/docs-mcp',
        title: 'Tandem Docs MCP',
        repository: { url: 'https://github.com/frumu-ai/tandem' },
        remotes: [{ type: 'streamable-http', url: 'https://tandem.ac/mcp' }],
      },
      _meta: { 'io.modelcontextprotocol.registry/official': { isLatest: true, status: 'active' } },
    });
    expect(valid).toEqual({
      registryName: 'ac.tandem/docs-mcp',
      displayName: 'Tandem Docs MCP',
      domain: 'tandem.ac',
      remoteUrl: 'https://tandem.ac/mcp',
      repositoryUrl: 'https://github.com/frumu-ai/tandem',
    });
  });

  it('persists only live-verified reachable MCP servers with tools and formats RSS GUIDs cleanly', async () => {
    const { db, d1 } = createSqliteD1();

    const mockRegistryFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          servers: [
            {
              server: {
                name: 'ac.tandem/docs-mcp',
                title: 'Tandem Docs MCP',
                repository: { url: 'https://github.com/frumu-ai/tandem' },
                remotes: [{ type: 'streamable-http', url: 'https://tandem.ac/mcp' }],
              },
              _meta: { 'io.modelcontextprotocol.registry/official': { isLatest: true } },
            },
            {
              server: {
                name: 'dead/offline-mcp',
                title: 'Dead Offline MCP',
                remotes: [{ type: 'streamable-http', url: 'https://dead-offline.net/mcp' }],
              },
              _meta: { 'io.modelcontextprotocol.registry/official': { isLatest: true } },
            },
          ],
          metadata: { nextCursor: 'cursor_next_1' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const mockInspect = async (url: string): Promise<InspectionReport> => {
      if (url.includes('dead-offline.net')) {
        return {
          id: 'rep_dead',
          targetDomain: 'dead-offline.net',
          targetUrl: url,
          inspectedAt: '2026-12-21T23:50:00Z',
          score: { grade: 'F', numericalScore: 0, passCount: 0, warnCount: 0, failCount: 2 },
          findings: [
            {
              id: 'transport_unreachable',
              stage: 'transport',
              title: 'Unreachable',
              status: 'fail',
              message: 'Connection refused',
            },
          ],
          hashes: {
            schema_sha256: '',
            descriptions_sha256: '',
            tool_count: 0,
            calculated_at: '2026-12-21T23:50:00Z',
          },
          tools: [],
          tokenCostEstimate: 0,
          generatedArtifacts: {
            mcpServerJson: '{}',
            a2aAgentCardJson: '{}',
            dnsAidRecords: '',
            actionguardJson: '{}',
            githubActionWorkflow: '',
          },
        };
      }
      return {
        id: 'rep_tandem',
        targetDomain: 'tandem.ac',
        targetUrl: url,
        inspectedAt: '2026-12-21T23:50:00Z',
        score: { grade: 'A', numericalScore: 92, passCount: 4, warnCount: 1, failCount: 0 },
        findings: [
          {
            id: 'transport_latency_fast',
            stage: 'transport',
            title: 'Fast',
            status: 'pass',
            message: '42ms',
            details: 42,
          },
        ],
        hashes: {
          schema_sha256: 'c'.repeat(64),
          descriptions_sha256: 'd'.repeat(64),
          tool_count: 3,
          calculated_at: '2026-12-21T23:50:00Z',
        },
        tools: [
          { name: 'search_docs', description: 'Search docs', inputSchema: { type: 'object' } },
        ],
        tokenCostEstimate: 95,
        generatedArtifacts: {
          mcpServerJson: '{}',
          a2aAgentCardJson: '{}',
          dnsAidRecords: '',
          actionguardJson: '{}',
          githubActionWorkflow: '',
        },
      };
    };

    const result = await syncCrawlerCatalog({ actionguard_db: d1 } as Env, {
      fetchFn: mockRegistryFetch,
      inspectFn: mockInspect,
      persistReport: persistInspectionReport,
    });

    expect(result).toEqual({
      scanned: 2,
      probed: 2,
      synced: 1,
      skippedUnreachable: 1,
      nextCursor: 'cursor_next_1',
      newSlugs: ['tandem.ac'],
      total: 1,
    });

    const svc = db
      .prepare(
        'SELECT display_name, repository_url, overall_grade, listed FROM services WHERE slug=?',
      )
      .get('tandem.ac');
    expect(svc).toEqual({
      display_name: 'Tandem Docs MCP',
      repository_url: 'https://github.com/frumu-ai/tandem',
      overall_grade: 'A',
      listed: 1,
    });

    // Trigger schema drift on tandem.ac + hidden owner service to verify queryRecentListedDrifts & /feed.xml
    await persistInspectionReport(
      d1,
      {
        ...(await mockInspect('https://tandem.ac/mcp')),
        hashes: {
          schema_sha256: 'e'.repeat(64),
          descriptions_sha256: 'd'.repeat(64),
          tool_count: 3,
          calculated_at: '2026-12-21T23:55:00Z',
        },
      },
      false,
    );

    await persistInspectionReport(
      d1,
      {
        ...(await mockInspect('https://mcp.families.care/mcp')),
        targetDomain: 'mcp.families.care',
      },
      true,
    );
    await persistInspectionReport(d1, {
      ...(await mockInspect('https://mcp.families.care/mcp')),
      targetDomain: 'mcp.families.care',
      hashes: {
        schema_sha256: 'f'.repeat(64),
        descriptions_sha256: 'd'.repeat(64),
        tool_count: 3,
        calculated_at: '2026-12-21T23:56:00Z',
      },
    });

    const listedDrifts = await queryRecentListedDrifts(d1);
    expect(listedDrifts).toHaveLength(1);
    expect(listedDrifts[0].service_slug).toBe('tandem.ac');

    // Verify /feed.xml has single snap_ prefix (never snap_snap_) and no hardcoded 43+
    const feedRes = await worker.fetch(
      new Request('https://actionguard.ai/feed.xml'),
      { actionguard_db: d1 } as Env,
      {} as ExecutionContext,
    );
    const feedXml = await feedRes.text();
    expect(feedXml).not.toContain('snap_snap_');
    expect(feedXml).not.toContain('43+');
    expect(feedXml).toContain('<guid isPermaLink="false">snap_');

    db.close();
  });
});
