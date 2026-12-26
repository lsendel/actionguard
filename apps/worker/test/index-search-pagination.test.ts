import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import worker from '../src/index.js';
import type { Env } from '../src/types.js';
import { queryListedIndexPage } from '../src/ui.js';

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

  const rows: Array<[string, string, string, string, string, number]> = [
    ['srv_ag', 'actionguard.ai', 'ActionGuard Inspector', 'actionguard.ai', 'A', 1],
    ['srv_tandem', 'tandem.ac', 'Tandem Docs MCP', 'tandem.ac', 'B', 1],
    ['srv_alex', 'alexeysound.ae', 'Alexey Sound MCP', 'alexeysound.ae', 'A+', 1],
    ['srv_hidden', 'families-care-mcp', 'Families Care Hidden', 'mcp.families.care', 'A+', 0],
  ];

  for (const [id, slug, name, domain, grade, listed] of rows) {
    const tier = slug === 'actionguard.ai' ? 'Domain Verified' : 'Unverified (curated listing)';
    db.prepare(
      `INSERT INTO services (id, org_id, slug, display_name, canonical_domain, overall_grade, verification_tier, listed, owner_fleet)
       VALUES (?, 'org_1', ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, slug, name, domain, grade, tier, listed, listed === 0 ? 1 : 0);
    db.prepare(
      `INSERT INTO service_endpoints (id, service_id, protocol, url, last_status)
       VALUES (?, ?, 'mcp_streamable_http', ?, 'up')`,
    ).run(`ep_${id}`, id, `https://${domain}/mcp`);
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

describe('Reliability Index Search, Grade Filtering, Pagination & /api/servers', () => {
  it('filters by query and grade, paginates cleanly, and never leaks listed=0 owner services', async () => {
    const { db, d1 } = createSeededD1();

    // Unfiltered page 1 with pageSize=2 returns 2 of 3 listed services, prioritizing Domain Verified first
    const page1 = await queryListedIndexPage(d1, { page: 1, pageSize: 2 });
    expect(page1.totalCount).toBe(3);
    expect(page1.filteredCount).toBe(3);
    expect(page1.totalPages).toBe(2);
    expect(page1.services.map((s) => s.slug)).toEqual(['actionguard.ai', 'alexeysound.ae']);

    // Page 2 returns remaining listed service
    const page2 = await queryListedIndexPage(d1, { page: 2, pageSize: 2 });
    expect(page2.services.map((s) => s.slug)).toEqual(['tandem.ac']);

    // Searching for hidden owner domain returns 0 matches
    const hiddenSearch = await queryListedIndexPage(d1, { q: 'families' });
    expect(hiddenSearch.filteredCount).toBe(0);
    expect(hiddenSearch.services).toHaveLength(0);

    // Grade filter 'verified' returns only Domain Verified listed services
    const verifiedOnly = await queryListedIndexPage(d1, { grade: 'verified' });
    expect(verifiedOnly.services.map((s) => s.slug)).toEqual(['actionguard.ai']);

    // Grade filter 'A+' returns only listed A+ service (excluding hidden A+ owner service)
    const apOnly = await queryListedIndexPage(d1, { grade: 'A+' });
    expect(apOnly.services.map((s) => s.slug)).toEqual(['alexeysound.ae']);

    db.close();
  });

  it('serves /api/servers JSON catalog search and /index filtered HTML controls', async () => {
    const { db, d1 } = createSeededD1();

    const apiRes = await worker.fetch(
      new Request('https://actionguard.ai/api/servers?q=tandem&limit=10'),
      { actionguard_db: d1 } as Env,
      {} as ExecutionContext,
    );
    expect(apiRes.status).toBe(200);
    const body = (await apiRes.json()) as {
      totalCount: number;
      filteredCount: number;
      servers: Array<{ slug: string }>;
    };
    expect(body.totalCount).toBe(3);
    expect(body.filteredCount).toBe(1);
    expect(body.servers.map((s) => s.slug)).toEqual(['tandem.ac']);

    const htmlRes = await worker.fetch(
      new Request('https://actionguard.ai/index?grade=B'),
      { actionguard_db: d1 } as Env,
      {} as ExecutionContext,
    );
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain('Tandem Docs MCP');
    expect(html).not.toContain('Families Care Hidden');
    expect(html).toContain('JSON API: /api/servers');

    db.close();
  });
});
