import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { verifyLiveReadback } from '../../../scripts/deploy-worker.mjs';
import worker from '../src/index.js';
import type { Env } from '../src/types.js';

const root = join(__dirname, '..');

function createV1012D1() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(readFileSync(join(root, 'migrations', '0001_initial.sql'), 'utf8'));
  db.exec(`
    CREATE TABLE IF NOT EXISTS probes (
      id TEXT PRIMARY KEY,
      endpoint_id TEXT NOT NULL REFERENCES service_endpoints(id) ON DELETE CASCADE,
      probed_at TEXT NOT NULL DEFAULT (datetime('now')),
      status TEXT NOT NULL,
      latency_ms INTEGER,
      grade TEXT,
      findings_json TEXT NOT NULL DEFAULT '[]'
    );
  `);
  for (const file of [
    '0004_service_visibility.sql',
    '0005_owner_registration_visibility.sql',
    '0007_service_tools_and_latency_backfill.sql',
  ]) {
    db.exec(readFileSync(join(root, 'migrations', file), 'utf8'));
  }

  db.exec(
    "INSERT INTO organizations (id, name, slug) VALUES ('org_pub', 'Public Org', 'public-org')",
  );

  const pinBook = 'b'.repeat(64);
  const pinName = 'c'.repeat(64);
  const pinHidden = 'd'.repeat(64);

  // 1) Server whose domain/name does NOT contain "reservation", but its indexed tool does
  db.prepare(
    `INSERT INTO services (id, org_id, slug, display_name, canonical_domain, overall_grade, verification_tier, listed, owner_fleet)
     VALUES ('srv_alpha', 'org_pub', 'alpha-hub.io', 'Alpha Hub MCP', 'alpha-hub.io', 'A+', 'Domain Verified', 1, 0)`,
  ).run();
  db.prepare(
    `INSERT INTO service_endpoints (id, service_id, protocol, url, current_schema_sha256, current_descriptions_sha256, last_status, last_latency_ms, last_checked_at)
     VALUES ('ep_alpha', 'srv_alpha', 'mcp_streamable_http', 'https://alpha-hub.io/mcp', ?, ?, 'up', 31, '2027-01-01 20:00:00')`,
  ).run(pinBook, '1'.repeat(64));
  db.prepare(
    `INSERT INTO service_tools (endpoint_id, tool_name, description, param_names)
     VALUES ('ep_alpha', 'create_table_reservation', 'Book restaurant dining slots instantaneously', '["venue_id","party_size"]')`,
  ).run();
  db.prepare(
    `INSERT INTO service_tools (endpoint_id, tool_name, description, param_names)
     VALUES ('ep_alpha', 'cancel_slot', 'Cancel an active booking', '["booking_id"]')`,
  ).run();

  // 2) Server whose display_name directly matches "reservation" (should rank ahead of capability-only hit)
  db.prepare(
    `INSERT INTO services (id, org_id, slug, display_name, canonical_domain, overall_grade, verification_tier, listed, owner_fleet)
     VALUES ('srv_direct', 'org_pub', 'reservation-cloud.dev', 'Reservation Cloud MCP', 'reservation-cloud.dev', 'B', 'Unverified (curated listing)', 1, 0)`,
  ).run();
  db.prepare(
    `INSERT INTO service_endpoints (id, service_id, protocol, url, current_schema_sha256, current_descriptions_sha256, last_status, last_latency_ms, last_checked_at)
     VALUES ('ep_direct', 'srv_direct', 'mcp_streamable_http', 'https://reservation-cloud.dev/mcp', ?, ?, 'up', 85, '2027-01-01 20:00:00')`,
  ).run(pinName, '2'.repeat(64));

  // 3) Hidden owner-fleet server with matching tool — must NEVER appear in public routing or RSS
  db.prepare(
    `INSERT INTO services (id, org_id, slug, display_name, canonical_domain, overall_grade, verification_tier, listed, owner_fleet)
     VALUES ('srv_hidden', 'org_pub', 'families-care-mcp', 'Families Care Reservation', 'mcp.families.care', 'A+', 'Domain Verified', 0, 1)`,
  ).run();
  db.prepare(
    `INSERT INTO service_endpoints (id, service_id, protocol, url, current_schema_sha256, current_descriptions_sha256, last_status, last_latency_ms, last_checked_at)
     VALUES ('ep_hidden', 'srv_hidden', 'mcp_streamable_http', 'https://mcp.families.care/mcp', ?, ?, 'up', 12, '2027-01-01 20:00:00')`,
  ).run(pinHidden, '3'.repeat(64));
  db.prepare(
    `INSERT INTO service_tools (endpoint_id, tool_name, description, param_names)
     VALUES ('ep_hidden', 'private_reservation_lookup', 'Internal reservation tool', '["id"]')`,
  ).run();

  // Snapshots + Drift event for /feed.xml deep-link test
  db.prepare(
    `INSERT INTO snapshots (id, endpoint_id, observed_at, schema_sha256, descriptions_sha256, tool_count, lint_score, r2_payload_key)
     VALUES ('snap_old', 'ep_alpha', '2027-01-01T10:00:00Z', ?, ?, 1, 96, 'reports/old.json')`,
  ).run('9'.repeat(64), '1'.repeat(64));
  db.prepare(
    `INSERT INTO snapshots (id, endpoint_id, observed_at, schema_sha256, descriptions_sha256, tool_count, lint_score, r2_payload_key)
     VALUES ('snap_new', 'ep_alpha', '2027-01-01 18:30:00', ?, ?, 2, 98, 'reports/new.json')`,
  ).run(pinBook, '1'.repeat(64));
  db.prepare(
    `INSERT INTO drift_events (id, endpoint_id, from_snapshot_id, to_snapshot_id, detected_at, severity, change_type, summary_json)
     VALUES ('drift_alpha_1', 'ep_alpha', 'snap_old', 'snap_new', '2027-01-01 18:30:05', 'breaking', 'schema_modified', ?)`,
  ).run(
    JSON.stringify({
      previousSchemaHash: '9'.repeat(64),
      newSchemaHash: pinBook,
    }),
  );

  // Hidden drift event — must NEVER appear in /feed.xml
  db.prepare(
    `INSERT INTO snapshots (id, endpoint_id, observed_at, schema_sha256, descriptions_sha256, tool_count, lint_score, r2_payload_key)
     VALUES ('snap_hid_1', 'ep_hidden', '2027-01-01 19:00:00', ?, ?, 1, 99, 'reports/h1.json')`,
  ).run(pinHidden, '3'.repeat(64));
  db.prepare(
    `INSERT INTO drift_events (id, endpoint_id, from_snapshot_id, to_snapshot_id, detected_at, severity, change_type, summary_json)
     VALUES ('drift_hidden_1', 'ep_hidden', 'snap_hid_1', 'snap_hid_1', '2027-01-01 19:00:05', 'breaking', 'schema_modified', '{}')`,
  ).run();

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

  return { db, d1, pinBook };
}

describe('Capability-Aware Trust Routing, Deep-Link Drift Feeds & Deploy Readback (v1.0.12)', () => {
  it('matches indexed service_tools in /v1/routing/resolve, ranks identity hits first, returns proxy_url, and hides listed=0 rows', async () => {
    const { db, d1, pinBook } = createV1012D1();

    const res = await worker.fetch(
      new Request('https://actionguard.ai/v1/routing/resolve?q=reservation&grade=all'),
      { actionguard_db: d1 } as Env,
      {} as ExecutionContext,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      matches: Array<{
        slug: string;
        tool_count: number;
        matched_tools: string[];
        proxy_url: string;
      }>;
    };

    expect(body.matches).toHaveLength(2);
    // Identity match ranks first, capability match ranks second, hidden server excluded
    expect(body.matches[0].slug).toBe('reservation-cloud.dev');
    expect(body.matches[1].slug).toBe('alpha-hub.io');
    expect(body.matches[1].tool_count).toBe(2);
    expect(body.matches[1].matched_tools).toContain('create_table_reservation');
    expect(body.matches[1].proxy_url).toBe(
      `https://actionguard.ai/v1/proxy?target=${encodeURIComponent('https://alpha-hub.io/mcp')}&pin=${pinBook}`,
    );
    expect(JSON.stringify(body)).not.toContain('families.care');

    // Parameter-level capability query ("party_size") also resolves alpha-hub.io
    const paramRes = await worker.fetch(
      new Request('https://actionguard.ai/v1/routing/resolve?q=party_size'),
      { actionguard_db: d1 } as Env,
      {} as ExecutionContext,
    );
    const paramBody = (await paramRes.json()) as {
      matches: Array<{ slug: string; matched_tools: string[] }>;
    };
    expect(paramBody.matches).toHaveLength(1);
    expect(paramBody.matches[0].slug).toBe('alpha-hub.io');
    expect(paramBody.matches[0].matched_tools).toEqual(['create_table_reservation']);

    db.close();
  });

  it('embeds 1-click /diff?server=&from=&to= links in /feed.xml and excludes listed=0 events', async () => {
    const { db, d1 } = createV1012D1();

    const res = await worker.fetch(
      new Request('https://actionguard.ai/feed.xml'),
      { actionguard_db: d1 } as Env,
      {} as ExecutionContext,
    );
    expect(res.status).toBe(200);
    const xml = await res.text();

    expect(xml).toContain(
      '<link>https://actionguard.ai/diff?server=alpha-hub.io&amp;from=snap_old&amp;to=snap_new</link>'.replace(
        /&amp;/g,
        '&',
      ),
    );
    expect(xml).toContain(
      'Inspect visual diff: https://actionguard.ai/diff?server=alpha-hub.io&from=snap_old&to=snap_new',
    );
    expect(xml).not.toContain('families.care');
    expect(xml).not.toContain('drift_hidden_1');

    db.close();
  });

  it('retries verifyLiveReadback up to 8 attempts so ~12s edge propagation succeeds cleanly', async () => {
    let primaryCalls = 0;
    const expectedVersion = '77d64ae6-57b7-4404-9bed-beca60dee443';

    const result = await verifyLiveReadback({
      expectedVersion,
      sleep: async () => {},
      fetchFn: (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.startsWith('https://action-guard.com/status')) {
          return new Response(null, {
            status: 301,
            headers: { location: 'https://actionguard.ai/status' },
          });
        }
        primaryCalls += 1;
        // Simulate stale edge cache for first 4 attempts (~9-12s), propagating on attempt 5
        const version = primaryCalls < 5 ? '4442c2a1-f4ec-41a8-b12c-548aa215fe87' : expectedVersion;
        return new Response('ok', {
          status: 200,
          headers: { 'x-actionguard-worker-version': version },
        });
      }) as typeof fetch,
    });

    expect(primaryCalls).toBe(5);
    expect(result).toEqual({
      status: 200,
      version: expectedVersion,
      redirectStatus: 301,
    });
  });
});
