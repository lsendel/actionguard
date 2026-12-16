import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Phase 1 (Dec 2026): the public index showed 38/40 fake listings seeded from
// hand-written addresses (fabricated *.mcp.modelcontextprotocol.io / *.mcp.io /
// *.a2a.agentic.io domains) that could never be reached, grading F or
// Unreachable. Migration 0006 hides exactly those 38 (hide-not-delete, the
// migration 0004 contract); the seed generator no longer recreates them.

const workerDir = join(__dirname, '..');
const migration = readFileSync(
  join(workerDir, 'migrations/0006_hide_fake_curated_listings.sql'),
  'utf8',
);
const seedGenerator = readFileSync(join(workerDir, 'scripts/seed-top-25-servers.ts'), 'utf8');
const seedSql = readFileSync(join(workerDir, 'seed.sql'), 'utf8');

const FABRICATED_DOMAIN = /\.mcp\.modelcontextprotocol\.io|\.mcp\.io|\.a2a\.agentic\.io/;

const HIDDEN_SLUGS = [
  'api.github.com',
  'aws-s3-storage-mcp',
  'brave-search-mcp',
  'brave-search.mcp.modelcontextprotocol.io',
  'cloudflare-workers-mcp',
  'datadog-mcp',
  'docker-container-mcp',
  'elasticsearch-mcp',
  'fetch-mcp',
  'filesystem-mcp',
  'git-repo-mcp',
  'github-mcp',
  'github.com',
  'google-drive-mcp',
  'huggingface-mcp',
  'jira-tickets-mcp',
  'kubernetes-cluster-mcp',
  'kubernetes-mcp',
  'linear-issues-mcp',
  'linear-mcp',
  'memory-graph-mcp',
  'memory-mcp',
  'notion-mcp',
  'notion-workspace-mcp',
  'pagerduty-mcp',
  'postgres-mcp',
  'puppeteer-mcp',
  'redis-cache-mcp',
  'sentry-mcp',
  'sentry-telemetry-mcp',
  'sequentialthinking-mcp',
  'slack-mcp',
  'sqlite-mcp',
  'stripe-mcp',
  'stripe-payments-mcp',
  'travel-concierge-a2a',
  'weather-a2a-agent',
  'zendesk-mcp',
];

describe('Fake curated listings hidden (migration 0006)', () => {
  it('hides exactly the 38 fake listings, by slug, without deleting rows', () => {
    expect(migration).not.toMatch(/DELETE FROM services/i);
    expect(migration).toMatch(/UPDATE services\s+SET listed = 0/i);
    for (const slug of HIDDEN_SLUGS) {
      expect(migration).toContain(`'${slug}'`);
    }
  });

  it('only hides rows already grading F or Unreachable', () => {
    expect(migration).toMatch(/overall_grade IN \('F', 'Unreachable'\)/);
  });

  it('never hides the two legitimate grade-A services', () => {
    expect(migration).not.toContain("'actionguard.ai'");
    expect(migration).not.toContain("'actionguard-reference'");
  });

  it('never un-hides the four owner fleet services from migration 0004', () => {
    expect(migration).not.toMatch(/listed = 1/);
    for (const slug of ['families-care-mcp', 'wherecare-analytics', 'llm-boost']) {
      expect(migration).not.toContain(`'${slug}'`);
    }
  });

  it('seed generator no longer seeds fabricated domains', () => {
    expect(seedGenerator).not.toMatch(FABRICATED_DOMAIN);
  });

  it('generated seed.sql contains no fabricated domains', () => {
    expect(seedSql).not.toMatch(FABRICATED_DOMAIN);
  });

  it('generated seed.sql seeds only the legitimate reference entries', () => {
    const serviceInserts = seedSql.match(/INSERT OR REPLACE INTO services/g) ?? [];
    expect(serviceInserts.length).toBe(2);
    expect(seedSql).toContain('actionguard-reference');
    expect(seedSql).toContain('wherecare-analytics');
  });
});
