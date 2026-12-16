-- Migration 0006: hide the 38 fake curated listings from public surfaces.
--
-- These rows came from hand-written seed addresses (fabricated domains such as
-- *.mcp.modelcontextprotocol.io, *.mcp.io and *.a2a.agentic.io that do not
-- exist) plus two non-MCP placeholders (github.com, api.github.com). Every one
-- grades F or Unreachable because the endpoint was never real. They made the
-- public index 38/40 fake listings.
--
-- Hide-not-delete (same contract as migration 0004): listed=0 removes them
-- from the homepage index, status page, sitemap, IndexNow pings and routing
-- resolve while keeping rows, endpoints, probes and detail pages intact, so a
-- genuinely verified service can be re-listed later.
--
-- The two legitimate public services (actionguard.ai, actionguard-reference,
-- both grade A) stay listed. The four owner fleet services were already
-- hidden by migration 0004 and are untouched here.

UPDATE services
SET listed = 0
WHERE slug IN (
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
    'zendesk-mcp'
  )
  AND overall_grade IN ('F', 'Unreachable');
