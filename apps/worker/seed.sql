-- Auto-generated Seed SQL for Authoritative MCP Servers

INSERT OR REPLACE INTO organizations (id, name, slug, tier) VALUES ('org_wherecare_analytics', 'Where.Care Caregiver Analytics Agent', 'wherecare-analytics', 'community');
INSERT OR REPLACE INTO services (id, org_id, slug, display_name, canonical_domain, repository_url, verification_tier, overall_grade) VALUES ('srv_wherecare_analytics', 'org_wherecare_analytics', 'wherecare-analytics', 'Where.Care Caregiver Analytics Agent', 'analytics.where.care', 'https://github.com/where-care/analytics', 'Unverified (curated listing)', 'Pending');
INSERT OR REPLACE INTO service_endpoints (id, service_id, protocol, url, current_schema_sha256, current_descriptions_sha256, last_status, last_latency_ms, last_checked_at) VALUES ('ep_wherecare_analytics', 'srv_wherecare_analytics', 'mcp_streamable_http', 'https://analytics.where.care/mcp', NULL, NULL, 'unknown', NULL, NULL);

INSERT OR REPLACE INTO organizations (id, name, slug, tier) VALUES ('org_actionguard_reference', 'ActionGuard Reference MCP Server', 'actionguard-reference', 'community');
INSERT OR REPLACE INTO services (id, org_id, slug, display_name, canonical_domain, repository_url, verification_tier, overall_grade) VALUES ('srv_actionguard_reference', 'org_actionguard_reference', 'actionguard-reference', 'ActionGuard Reference MCP Server', 'demo.actionguard.ai', 'https://github.com/actionguard/mcp-demo', 'Unverified (curated listing)', 'Pending');
INSERT OR REPLACE INTO service_endpoints (id, service_id, protocol, url, current_schema_sha256, current_descriptions_sha256, last_status, last_latency_ms, last_checked_at) VALUES ('ep_actionguard_reference', 'srv_actionguard_reference', 'mcp_streamable_http', 'https://demo.actionguard.ai/mcp', NULL, NULL, 'unknown', NULL, NULL);

