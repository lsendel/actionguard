export interface LlmsVerifiedServer {
  slug: string;
  display_name: string;
  canonical_domain: string;
  overall_grade: string;
  verification_tier: string;
  url: string;
  current_schema_sha256: string | null;
}

export async function queryLlmsCatalogSummary(db?: D1Database): Promise<{
  totalListed: number;
  topServers: LlmsVerifiedServer[];
}> {
  if (!db) {
    return { totalListed: 0, topServers: [] };
  }
  try {
    const countRow = await db
      .prepare('SELECT COUNT(*) as total FROM services WHERE listed = 1')
      .first<{ total: number }>();
    const rows = await db
      .prepare(
        `SELECT s.slug, s.display_name, s.canonical_domain, s.overall_grade, s.verification_tier,
                e.url, e.current_schema_sha256
         FROM services s
         JOIN service_endpoints e ON s.id = e.service_id
         WHERE s.listed = 1
           AND s.overall_grade IN ('A+', 'A')
           AND (e.last_status IS NULL OR e.last_status != 'down')
         ORDER BY
           CASE WHEN s.verification_tier = 'Domain Verified' THEN 0 ELSE 1 END,
           CASE s.overall_grade WHEN 'A+' THEN 1 ELSE 2 END,
           COALESCE(e.last_latency_ms, 999999) ASC
         LIMIT 25`,
      )
      .all<LlmsVerifiedServer>();

    return {
      totalListed: countRow?.total ?? 0,
      topServers: rows.results || [],
    };
  } catch {
    return { totalListed: 0, topServers: [] };
  }
}

export function renderLlmsTxt(totalListed: number): string {
  const countText = totalListed > 0 ? `${totalListed} live-verified` : 'continuously monitored';
  return `# ActionGuard.ai

> Cryptographic schema drift detection, prompt-poisoning defense, and continuous edge reliability monitoring across ${countText} Model Context Protocol (MCP) and Agent2Agent (A2A) servers.

## Protocol & Machine Endpoints

- [Change Check API](https://actionguard.ai/docs/change-check): \`GET|POST https://actionguard.ai/v1/check\` with \`url\` and optional \`schema_sha256\` + \`descriptions_sha256\`. Use the server only when \`action\` is \`proceed\`.
- [Streamable HTTP MCP Server](https://actionguard.ai/mcp): JSON-RPC 2.0 MCP endpoint exposing \`actionguard_inspect\`, \`actionguard_check_drift\`, \`actionguard_search_servers\`, and \`actionguard_search_tools\`.
- [Official MCP Registry Manifest](https://actionguard.ai/server.json): \`io.github.lsendel/actionguard\` registry metadata.
- [A2A v1.0 Agent Card](https://actionguard.ai/.well-known/agent-card.json): Agent2Agent capability and interface declaration.
- [Full LLM Reference](https://actionguard.ai/llms-full.txt): Complete API schemas, CI gate YAML, zero-trust proxy patterns, and Grade-A verified MCP server pins.

## Public Discovery & Integrity Feeds

- [Agent Reliability Index](https://actionguard.ai/index): Searchable, grade-filtered leaderboard of verified public MCP servers.
- [MCP Tool Capability Explorer](https://actionguard.ai/tools): Searchable web directory of verified MCP tools, descriptions, and parameters (\`?q=&grade=&page=\`).
- [1-Click Zero-Trust Client Configurator](https://actionguard.ai/connect): Generate drift-locked Claude Desktop, Cursor, VS Code, Zed, Windsurf, and Claude Code configs.
- [JSON Catalog Search API](https://actionguard.ai/api/servers): Paginated JSON search (\`?q=&grade=&page=&limit=\`).
- [Capability-Level MCP Tool Search API](https://actionguard.ai/api/tools): Search verified MCP tools by capability/parameter (\`?q=&grade=&page=&limit=\`) and retrieve pinned \`schema_sha256\` digests.
- [Trust-Aware Routing Resolver](https://actionguard.ai/v1/routing/resolve): Capability-aware MCP server resolver (\`?q=&grade=&limit=\`) returning \`matched_tools\`, \`tool_count\`, pinned \`schema_sha256\` digests, and Zero-Trust \`proxy_url\` locks.
- [Visual Schema & Prompt Diff Inspector](https://actionguard.ai/diff): Side-by-side structural parameter and prompt-mutation diff viewer.
- [Ecosystem Status & Drift Feed](https://actionguard.ai/status): Live availability and [RSS 2.0 Drift Feed](https://actionguard.ai/feed.xml).

## Engineering Guides

- [Protocol Guides Hub](https://actionguard.ai/docs)
- [Change Check: verify an MCP server before trusting it](https://actionguard.ai/docs/change-check)
- [Preventing MCP Schema Drift & Tool Poisoning](https://actionguard.ai/docs/mcp-schema-drift)
- [Zero-Trust Runtime Gateway Proxy](https://actionguard.ai/docs/zero-trust-proxy)
- [GitHub Actions PR Schema Gate](https://actionguard.ai/docs/github-pr-gate)
- [A2A v1.0 Agent Card Specification](https://actionguard.ai/docs/a2a-agent-card-generator)
- [DNS-AID Cryptographic Discovery](https://actionguard.ai/docs/dns-aid-setup)
`;
}

export function renderLlmsFullTxt(totalListed: number, topServers: LlmsVerifiedServer[]): string {
  const serverLines =
    topServers.length > 0
      ? topServers
          .map((s) => {
            const pin = s.current_schema_sha256
              ? `schema_sha256=${s.current_schema_sha256}`
              : 'unpinned';
            return `- **${s.display_name}** (\`${s.overall_grade}\`, ${s.verification_tier}): \`${s.url}\` | ${pin} | https://actionguard.ai/servers/${encodeURIComponent(s.slug)}`;
          })
          .join('\n')
      : '- Query `GET https://actionguard.ai/api/servers` for current verified endpoints.';

  return `${renderLlmsTxt(totalListed)}
---

## 1. Connect AI Agents to ActionGuard MCP (\`https://actionguard.ai/mcp\`)

\`\`\`json
{
  "mcpServers": {
    "actionguard": {
      "url": "https://actionguard.ai/mcp"
    }
  }
}
\`\`\`

Available read-only MCP tools:
1. \`actionguard_inspect({ "url": "https://example.com/mcp" })\`: Runs a 5-stage live protocol, schema strictness, token-cost, and prompt-injection audit and returns \`schema_sha256\` + \`descriptions_sha256\`.
2. \`actionguard_check_drift({ "url": "https://example.com/mcp", "pinnedSchemaHash": "<64-hex-sha256>", "pinnedDescriptionsHash": "<64-hex-sha256>" })\`: Compares the live tool catalog with your pins (or the last recorded version) and returns \`verdict\` and \`action\`.
3. \`actionguard_search_servers({ "query": "docs", "grade": "A", "limit": 10 })\`: Searches verified public MCP servers and returns live endpoint URLs and pinned \`schema_sha256\` digests.
4. \`actionguard_search_tools({ "query": "weather", "grade": "A", "limit": 10 })\`: Searches indexed MCP tools by capability, description, or parameter name across verified public servers.

## 2. Lock Upstream MCP Schemas in GitHub Actions CI

\`\`\`yaml
name: Verify Upstream MCP Tools
on: [pull_request]
jobs:
  verify-mcp:
    runs-on: ubuntu-latest
    steps:
      - uses: lsendel/actionguard@v1
        with:
          target_url: 'https://actionguard.ai/mcp'
          pinned_hash: 'e6526042d17629662c3058bf6e7623ea64db560fae0a7cb3767b6d1cd368681d'
\`\`\`

## 3. Zero-Trust Runtime Proxy (\`HTTP 423 Locked\` on Drift or Poisoning)

Route MCP JSON-RPC calls through \`https://actionguard.ai/v1/proxy?target=<encoded_mcp_url>&pin=<64_hex_schema_sha256>\`. If the upstream tool catalog mutates away from \`pin\` or fails prompt-injection checks, the edge firewall blocks execution with \`HTTP 423 Locked\` before poisoned descriptions reach the LLM context.

## 4. Top Grade-A Verified Public MCP Servers (${topServers.length} sample of ${totalListed} monitored)

${serverLines}
`;
}
