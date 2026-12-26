import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import worker from '../src/index.js';
import { generateServerJsonLd } from '../src/seo.js';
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
    "INSERT INTO organizations (id, name, slug) VALUES ('org_1', 'Public Org', 'public-org')",
  );

  const rows: Array<[string, string, string, string, string, number, number]> = [
    ['srv_ag', 'actionguard.ai', 'ActionGuard Inspector', 'actionguard.ai', 'A', 1, 22],
    ['srv_tandem', 'tandem.ac', 'Tandem Docs MCP', 'tandem.ac', 'B', 1, 45],
    ['srv_hidden', 'families-care-mcp', 'Families Care Hidden', 'mcp.families.care', 'A+', 0, 15],
  ];

  for (const [id, slug, name, domain, grade, listed, latency] of rows) {
    const tier = slug === 'actionguard.ai' ? 'Domain Verified' : 'Unverified (curated listing)';
    db.prepare(
      `INSERT INTO services (id, org_id, slug, display_name, canonical_domain, overall_grade, verification_tier, listed, owner_fleet)
       VALUES (?, 'org_1', ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, slug, name, domain, grade, tier, listed, listed === 0 ? 1 : 0);
    db.prepare(
      `INSERT INTO service_endpoints (id, service_id, protocol, url, current_schema_sha256, last_status, last_latency_ms, last_checked_at)
       VALUES (?, ?, 'mcp_streamable_http', ?, ?, 'up', ?, '2026-12-26 01:45:00')`,
    ).run(`ep_${id}`, id, `https://${domain}/mcp`, 'a'.repeat(64), latency);
  }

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
  } as unknown as D1Database;

  return { db, d1 };
}

describe('/docs hub, /servers redirect, actionguard_search_servers MCP tool, and SEO scaling', () => {
  it('serves /docs protocol guides hub (200) and redirects /servers -> /index (301)', async () => {
    const docsRes = await worker.fetch(
      new Request('https://actionguard.ai/docs'),
      {} as Env,
      {} as ExecutionContext,
    );
    expect(docsRes.status).toBe(200);
    const docsHtml = await docsRes.text();
    expect(docsHtml).toContain('Protocol &amp; Security Guides');
    expect(docsHtml).toContain('/docs/mcp-schema-drift');

    const serversRes = await worker.fetch(
      new Request('https://actionguard.ai/servers'),
      {} as Env,
      {} as ExecutionContext,
    );
    expect(serversRes.status).toBe(301);
    expect(serversRes.headers.get('location')).toBe('/index');
  });

  it('exposes actionguard_search_servers over /mcp and filters /v1/routing/resolve without leaking hidden rows', async () => {
    const { db, d1 } = createSeededD1();

    const listRes = await worker.fetch(
      new Request('https://actionguard.ai/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }),
      { actionguard_db: d1 } as Env,
      {} as ExecutionContext,
    );
    const listBody = (await listRes.json()) as {
      result: { tools: Array<{ name: string }> };
    };
    expect(listBody.result.tools.map((t) => t.name)).toContain('actionguard_search_servers');

    const callRes = await worker.fetch(
      new Request('https://actionguard.ai/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'actionguard_search_servers', arguments: { query: 'tandem' } },
        }),
      }),
      { actionguard_db: d1 } as Env,
      {} as ExecutionContext,
    );
    const callBody = (await callRes.json()) as {
      result: { content: Array<{ text: string }> };
    };
    const parsed = JSON.parse(callBody.result.content[0].text) as {
      count: number;
      matches: Array<{ slug: string; current_schema_sha256: string }>;
    };
    expect(parsed.count).toBe(1);
    expect(parsed.matches[0].slug).toBe('tandem.ac');
    expect(parsed.matches[0].current_schema_sha256).toBe('a'.repeat(64));

    const hiddenRes = await worker.fetch(
      new Request('https://actionguard.ai/v1/routing/resolve?q=families&grade=all'),
      { actionguard_db: d1 } as Env,
      {} as ExecutionContext,
    );
    const hiddenBody = (await hiddenRes.json()) as { matches: unknown[] };
    expect(hiddenBody.matches).toHaveLength(0);

    db.close();
  });

  it('includes <lastmod> and /docs in sitemap.xml and uses enriched repository_url in JSON-LD', async () => {
    const { db, d1 } = createSeededD1();

    const sitemapRes = await worker.fetch(
      new Request('https://actionguard.ai/sitemap.xml'),
      { actionguard_db: d1 } as Env,
      {} as ExecutionContext,
    );
    const xml = await sitemapRes.text();
    expect(xml).toContain('<loc>https://actionguard.ai/docs</loc>');
    expect(xml).toMatch(/<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/);
    expect(xml).not.toContain('families-care-mcp');

    const jsonLd = JSON.parse(
      generateServerJsonLd({
        display_name: 'Tandem Docs MCP',
        canonical_domain: 'tandem.ac',
        overall_grade: 'B',
        repository_url: 'https://github.com/frumu-ai/tandem',
      }),
    ) as { codeRepository: string };
    expect(jsonLd.codeRepository).toBe('https://github.com/frumu-ai/tandem');

    db.close();
  });
});
