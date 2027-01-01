import type { InspectionReport, McpToolDefinition } from '@actionguard/core';
import type { Env } from './types.js';

export interface IndexedToolMatch {
  tool_name: string;
  description: string;
  param_names: string;
  server: {
    slug: string;
    display_name: string;
    canonical_domain: string;
    overall_grade: string;
    verification_tier: string;
    endpoint_url: string;
    schema_sha256: string | null;
    latency_ms: number | null;
  };
}

export function extractReportLatencyMs(report: Pick<InspectionReport, 'findings'>): number | null {
  const finding = report.findings.find(
    (f) =>
      f.id === 'transport_latency_fast' ||
      f.id === 'transport_latency_slow' ||
      f.id === 'transport_latency_standard',
  );
  if (!finding) return null;

  if (typeof finding.details === 'number' && Number.isFinite(finding.details)) {
    return Math.max(1, Math.round(finding.details));
  }

  if (
    finding.details &&
    typeof finding.details === 'object' &&
    'latencyMs' in finding.details &&
    typeof (finding.details as { latencyMs?: unknown }).latencyMs === 'number'
  ) {
    const val = (finding.details as { latencyMs: number }).latencyMs;
    if (Number.isFinite(val)) {
      return Math.max(1, Math.round(val));
    }
  }

  const match = finding.message?.match(/(\d+)\s*ms/i);
  if (match) {
    const parsed = Number.parseInt(match[1], 10);
    if (Number.isFinite(parsed)) {
      return Math.max(1, parsed);
    }
  }

  return null;
}

export function extractToolParamNames(tool: McpToolDefinition): string {
  const schema = tool.inputSchema as { properties?: Record<string, unknown> } | undefined;
  if (!schema || !schema.properties || typeof schema.properties !== 'object') {
    return '';
  }
  return Object.keys(schema.properties).slice(0, 32).join(', ');
}

export async function syncEndpointTools(
  db: D1Database | undefined,
  endpointId: string,
  tools: McpToolDefinition[] | undefined,
): Promise<void> {
  if (!db || !endpointId || !Array.isArray(tools) || tools.length === 0) {
    return;
  }
  try {
    const stmts: D1PreparedStatement[] = [
      db.prepare('DELETE FROM service_tools WHERE endpoint_id = ?').bind(endpointId),
    ];
    const seen = new Set<string>();
    for (const tool of tools.slice(0, 200)) {
      const name = (tool.name ?? '').trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      const desc = (tool.description ?? '').trim().slice(0, 600);
      const params = extractToolParamNames(tool).slice(0, 400);
      stmts.push(
        db
          .prepare(
            `INSERT INTO service_tools (endpoint_id, tool_name, description, param_names, updated_at)
             VALUES (?, ?, ?, ?, datetime('now'))`,
          )
          .bind(endpointId, name, desc, params),
      );
    }
    if (stmts.length > 1) {
      await db.batch(stmts);
    }
  } catch {
    // Non-fatal on minimal unit-test fixtures that do not load migration 0007
  }
}

export async function backfillServiceToolsFromR2(
  env: Env,
  limit = 50,
): Promise<{ inspected: number; indexedEndpoints: number; indexedTools: number }> {
  if (!env.actionguard_db || !env.actionguard_evidence) {
    return { inspected: 0, indexedEndpoints: 0, indexedTools: 0 };
  }
  const clampedLimit = Math.min(Math.max(Math.trunc(limit) || 50, 1), 200);
  try {
    const candidates = await env.actionguard_db
      .prepare(
        `SELECT ep.id as endpoint_id,
                (
                  SELECT sn.r2_payload_key
                  FROM snapshots sn
                  WHERE sn.endpoint_id = ep.id
                    AND sn.r2_payload_key LIKE 'reports/%'
                  ORDER BY REPLACE(sn.observed_at, 'T', ' ') DESC, sn.rowid DESC
                  LIMIT 1
                ) as r2_key
         FROM service_endpoints ep
         WHERE NOT EXISTS (
           SELECT 1 FROM service_tools st WHERE st.endpoint_id = ep.id
         )
         LIMIT ?`,
      )
      .bind(clampedLimit)
      .all<{ endpoint_id: string; r2_key: string | null }>();

    let inspected = 0;
    let indexedEndpoints = 0;
    let indexedTools = 0;

    for (const row of candidates.results || []) {
      if (!row.r2_key) continue;
      inspected += 1;
      const obj = await env.actionguard_evidence.get(row.r2_key).catch(() => null);
      if (!obj) continue;
      const parsed = await obj
        .json<{ tools?: McpToolDefinition[] }>()
        .catch(() => ({ tools: undefined }));
      if (Array.isArray(parsed.tools) && parsed.tools.length > 0) {
        await syncEndpointTools(env.actionguard_db, row.endpoint_id, parsed.tools);
        indexedEndpoints += 1;
        indexedTools += parsed.tools.length;
      }
    }

    return { inspected, indexedEndpoints, indexedTools };
  } catch {
    return { inspected: 0, indexedEndpoints: 0, indexedTools: 0 };
  }
}

export interface ServerEndpointTool {
  tool_name: string;
  description: string;
  param_names: string;
}

export async function queryEndpointTools(
  db: D1Database | undefined,
  endpointIds: string[],
): Promise<ServerEndpointTool[]> {
  if (!db || endpointIds.length === 0) {
    return [];
  }
  try {
    const rows = await db
      .prepare(
        `SELECT tool_name, description, param_names
         FROM service_tools
         WHERE endpoint_id IN (${endpointIds.map(() => '?').join(',')})
         ORDER BY tool_name ASC
         LIMIT 200`,
      )
      .bind(...endpointIds)
      .all<ServerEndpointTool>();
    return rows.results || [];
  } catch {
    return [];
  }
}

const ALLOWED_TOOL_GRADES = new Set(['A+', 'A', 'B', 'C', 'D', 'verified', 'all']);

export async function searchVerifiedTools(
  db: D1Database,
  raw: { q?: string; grade?: string; page?: number; pageSize?: number } = {},
): Promise<{
  tools: IndexedToolMatch[];
  totalTools: number;
  filteredCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
  q: string;
  grade: string;
}> {
  const q = (raw.q ?? '').trim().slice(0, 80);
  const rawGrade = (raw.grade ?? '').trim();
  const grade = ALLOWED_TOOL_GRADES.has(rawGrade) ? rawGrade : '';
  const pageSize = Math.min(Math.max(Math.trunc(raw.pageSize ?? 25) || 25, 1), 100);
  const requestedPage = Math.max(Math.trunc(raw.page ?? 1) || 1, 1);

  try {
    const totalRow = await db
      .prepare(
        `SELECT COUNT(*) as total
         FROM service_tools t
         JOIN service_endpoints e ON t.endpoint_id = e.id
         JOIN services s ON e.service_id = s.id
         WHERE s.listed = 1`,
      )
      .first<{ total: number }>();
    const totalTools = totalRow?.total ?? 0;

    const whereParts: string[] = [
      's.listed = 1',
      "(e.last_status IS NULL OR e.last_status != 'down')",
    ];
    const whereArgs: unknown[] = [];

    if (q) {
      const like = `%${q.toLowerCase()}%`;
      whereParts.push(
        '(LOWER(t.tool_name) LIKE ? OR LOWER(t.description) LIKE ? OR LOWER(t.param_names) LIKE ? OR LOWER(s.display_name) LIKE ? OR LOWER(s.canonical_domain) LIKE ?)',
      );
      whereArgs.push(like, like, like, like, like);
    }

    if (grade === 'verified') {
      whereParts.push("s.verification_tier = 'Domain Verified'");
    } else if (grade && grade !== 'all') {
      whereParts.push('s.overall_grade = ?');
      whereArgs.push(grade);
    }

    const whereSql = whereParts.join(' AND ');
    const filteredRow = await db
      .prepare(
        `SELECT COUNT(*) as total
         FROM service_tools t
         JOIN service_endpoints e ON t.endpoint_id = e.id
         JOIN services s ON e.service_id = s.id
         WHERE ${whereSql}`,
      )
      .bind(...whereArgs)
      .first<{ total: number }>();
    const filteredCount = filteredRow?.total ?? 0;
    const totalPages = Math.max(1, Math.ceil(filteredCount / pageSize));
    const page = Math.min(requestedPage, totalPages);
    const offset = (page - 1) * pageSize;

    const rows = await db
      .prepare(
        `SELECT t.tool_name, t.description, t.param_names,
                s.slug, s.display_name, s.canonical_domain, s.overall_grade, s.verification_tier,
                e.url as endpoint_url, e.current_schema_sha256 as schema_sha256, e.last_latency_ms as latency_ms
         FROM service_tools t
         JOIN service_endpoints e ON t.endpoint_id = e.id
         JOIN services s ON e.service_id = s.id
         WHERE ${whereSql}
         ORDER BY
           CASE WHEN s.verification_tier = 'Domain Verified' THEN 0 ELSE 1 END,
           CASE s.overall_grade
             WHEN 'A+' THEN 1
             WHEN 'A' THEN 2
             WHEN 'B' THEN 3
             WHEN 'C' THEN 4
             WHEN 'D' THEN 5
             ELSE 6
           END,
           COALESCE(e.last_latency_ms, 999999) ASC,
           t.tool_name ASC
         LIMIT ? OFFSET ?`,
      )
      .bind(...whereArgs, pageSize, offset)
      .all<{
        tool_name: string;
        description: string;
        param_names: string;
        slug: string;
        display_name: string;
        canonical_domain: string;
        overall_grade: string;
        verification_tier: string;
        endpoint_url: string;
        schema_sha256: string | null;
        latency_ms: number | null;
      }>();

    const tools: IndexedToolMatch[] = (rows.results || []).map((r) => ({
      tool_name: r.tool_name,
      description: r.description,
      param_names: r.param_names,
      server: {
        slug: r.slug,
        display_name: r.display_name,
        canonical_domain: r.canonical_domain,
        overall_grade: r.overall_grade,
        verification_tier: r.verification_tier,
        endpoint_url: r.endpoint_url,
        schema_sha256: r.schema_sha256 ?? null,
        latency_ms: typeof r.latency_ms === 'number' ? r.latency_ms : null,
      },
    }));

    return {
      tools,
      totalTools,
      filteredCount,
      page,
      pageSize,
      totalPages,
      q,
      grade,
    };
  } catch {
    return {
      tools: [],
      totalTools: 0,
      filteredCount: 0,
      page: 1,
      pageSize,
      totalPages: 1,
      q,
      grade,
    };
  }
}
