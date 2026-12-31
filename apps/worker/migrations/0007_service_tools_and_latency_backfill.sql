-- Migration 0007: Capability-level MCP tool index (service_tools) + backfill NULL probe/endpoint latencies
-- from stored probes.findings_json ({ id: 'transport_latency_fast' | 'transport_latency_slow', details: { latencyMs } }).

CREATE TABLE IF NOT EXISTS service_tools (
  endpoint_id TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  param_names TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (endpoint_id, tool_name),
  FOREIGN KEY (endpoint_id) REFERENCES service_endpoints(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_service_tools_name ON service_tools(tool_name);

UPDATE probes
SET latency_ms = COALESCE(
  (
    SELECT CASE
      WHEN CAST(json_extract(je.value, '$.details.latencyMs') AS INTEGER) > 0
        THEN CAST(json_extract(je.value, '$.details.latencyMs') AS INTEGER)
      ELSE 1
    END
    FROM json_each(probes.findings_json) AS je
    WHERE json_valid(probes.findings_json)
      AND json_extract(je.value, '$.id') IN (
        'transport_latency_fast',
        'transport_latency_slow',
        'transport_latency_standard'
      )
      AND json_extract(je.value, '$.details.latencyMs') IS NOT NULL
    LIMIT 1
  ),
  latency_ms
)
WHERE latency_ms IS NULL
  AND findings_json IS NOT NULL
  AND json_valid(findings_json);

UPDATE service_endpoints
SET last_latency_ms = (
  SELECT p.latency_ms
  FROM probes p
  WHERE p.endpoint_id = service_endpoints.id
    AND p.latency_ms IS NOT NULL
    AND p.latency_ms > 0
  ORDER BY REPLACE(p.probed_at, 'T', ' ') DESC, p.rowid DESC
  LIMIT 1
)
WHERE last_latency_ms IS NULL OR last_latency_ms <= 0;
