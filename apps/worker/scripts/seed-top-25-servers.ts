import { type McpToolDefinition, computeDualHash } from '@actionguard/core';

interface SeedServer {
  slug: string;
  displayName: string;
  canonicalDomain: string;
  repoUrl: string;
  tools: McpToolDefinition[];
}

export const TOP_25_SERVERS: SeedServer[] = [
  {
    slug: 'wherecare-analytics',
    displayName: 'Where.Care Caregiver Analytics Agent',
    canonicalDomain: 'analytics.where.care',
    repoUrl: 'https://github.com/where-care/analytics',
    tools: [
      {
        name: 'query_care_providers',
        description: 'Queries verified healthcare professionals',
        inputSchema: { type: 'object', properties: { zip: { type: 'string' } }, required: ['zip'] },
        annotations: { readOnlyHint: true },
      },
    ],
  },
  {
    slug: 'actionguard-reference',
    displayName: 'ActionGuard Reference MCP Server',
    canonicalDomain: 'demo.actionguard.ai',
    repoUrl: 'https://github.com/actionguard/mcp-demo',
    tools: [
      {
        name: 'inspect_agent',
        description: 'Runs 5-stage edge audit against target endpoint',
        inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
        annotations: { readOnlyHint: true },
      },
    ],
  },
];

export async function generateSeedSql(): Promise<string> {
  let sql = '-- Auto-generated Seed SQL for Authoritative MCP Servers\n\n';

  for (const s of TOP_25_SERVERS) {
    const orgId = `org_${s.slug.replace(/[^a-zA-Z0-9]/g, '_')}`;
    const serviceId = `srv_${s.slug.replace(/[^a-zA-Z0-9]/g, '_')}`;
    const endpointId = `ep_${s.slug.replace(/[^a-zA-Z0-9]/g, '_')}`;

    sql += `INSERT OR REPLACE INTO organizations (id, name, slug, tier) VALUES ('${orgId}', '${s.displayName.replace(/'/g, "''")}', '${s.slug}', 'community');\n`;
    sql += `INSERT OR REPLACE INTO services (id, org_id, slug, display_name, canonical_domain, repository_url, verification_tier, overall_grade) VALUES ('${serviceId}', '${orgId}', '${s.slug}', '${s.displayName.replace(/'/g, "''")}', '${s.canonicalDomain}', '${s.repoUrl}', 'Unverified (curated listing)', 'Pending');\n`;
    sql += `INSERT OR REPLACE INTO service_endpoints (id, service_id, protocol, url, current_schema_sha256, current_descriptions_sha256, last_status, last_latency_ms, last_checked_at) VALUES ('${endpointId}', '${serviceId}', 'mcp_streamable_http', 'https://${s.canonicalDomain}/mcp', NULL, NULL, 'unknown', NULL, NULL);\n\n`;
  }

  return sql;
}
