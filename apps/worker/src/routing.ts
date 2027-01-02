import { buildZeroTrustProxyUrl } from './connect-ui.js';

export interface ResolvedServerMatch {
  id: string;
  slug: string;
  display_name: string;
  canonical_domain: string;
  overall_grade: string;
  verification_tier: string;
  url: string;
  current_schema_sha256: string | null;
  current_descriptions_sha256: string | null;
  last_latency_ms: number | null;
  tool_count: number;
  matched_tools: string[];
  profile_url: string;
  proxy_url: string;
}

const VALID_GRADES = new Set(['A+', 'A', 'B', 'C', 'D', 'verified', 'all']);

async function hasServiceToolsTable(db: D1Database): Promise<boolean> {
  try {
    const row = await db
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'service_tools'")
      .first<{ ok: number }>();
    return Boolean(row?.ok);
  } catch {
    return false;
  }
}

export async function resolveTrustedServers(
  db: D1Database,
  opts: { query?: string; grade?: string; limit?: number } = {},
): Promise<ResolvedServerMatch[]> {
  const q = (opts.query ?? '').trim().slice(0, 80);
  const rawGrade = (opts.grade ?? '').trim();
  const grade = VALID_GRADES.has(rawGrade) ? rawGrade : '';
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 10) || 10, 1), 50);

  const hasTools = await hasServiceToolsTable(db);

  const whereParts: string[] = [
    's.listed = 1',
    "s.overall_grade NOT IN ('F', 'Unreachable')",
    "(e.last_status IS NULL OR e.last_status != 'down')",
  ];
  const args: unknown[] = [];

  const pat = q ? `%${q.toLowerCase()}%` : '';
  if (q) {
    if (hasTools) {
      whereParts.push(
        `(LOWER(s.display_name) LIKE ? OR LOWER(s.canonical_domain) LIKE ? OR LOWER(s.slug) LIKE ?
          OR EXISTS (
            SELECT 1 FROM service_tools st
            WHERE st.endpoint_id = e.id
              AND (LOWER(st.tool_name) LIKE ? OR LOWER(st.description) LIKE ? OR LOWER(st.param_names) LIKE ?)
          ))`,
      );
      args.push(pat, pat, pat, pat, pat, pat);
    } else {
      whereParts.push(
        '(LOWER(s.display_name) LIKE ? OR LOWER(s.canonical_domain) LIKE ? OR LOWER(s.slug) LIKE ?)',
      );
      args.push(pat, pat, pat);
    }
  }

  if (grade === 'verified') {
    whereParts.push("s.verification_tier = 'Domain Verified'");
  } else if (grade && grade !== 'all') {
    whereParts.push('s.overall_grade = ?');
    args.push(grade);
  } else if (!q && !grade) {
    whereParts.push("s.overall_grade IN ('A+', 'A')");
  }

  const orderArgs: unknown[] = [];
  const identityPrioritySql = q
    ? 'CASE WHEN (LOWER(s.display_name) LIKE ? OR LOWER(s.canonical_domain) LIKE ? OR LOWER(s.slug) LIKE ?) THEN 0 ELSE 1 END,'
    : '';
  if (q) {
    orderArgs.push(pat, pat, pat);
  }

  const toolCountSelectSql = hasTools
    ? '(SELECT COUNT(*) FROM service_tools st WHERE st.endpoint_id = e.id) AS tool_count'
    : '0 AS tool_count';

  const rows = await db
    .prepare(
      `SELECT s.id, s.slug, s.display_name, s.canonical_domain, s.overall_grade, s.verification_tier,
              e.id AS endpoint_id, e.url, e.current_schema_sha256, e.current_descriptions_sha256, e.last_latency_ms,
              ${toolCountSelectSql}
       FROM services s
       JOIN service_endpoints e ON s.id = e.service_id
       WHERE ${whereParts.join(' AND ')}
       ORDER BY
         ${identityPrioritySql}
         CASE WHEN s.verification_tier = 'Domain Verified' THEN 0 ELSE 1 END,
         CASE s.overall_grade
           WHEN 'A+' THEN 1
           WHEN 'A' THEN 2
           WHEN 'B' THEN 3
           WHEN 'C' THEN 4
           WHEN 'D' THEN 5
           ELSE 6
         END,
         COALESCE(e.last_latency_ms, 999999) ASC
       LIMIT ?`,
    )
    .bind(...args, ...orderArgs, limit)
    .all<{
      id: string;
      slug: string;
      display_name: string;
      canonical_domain: string;
      overall_grade: string;
      verification_tier: string;
      endpoint_id: string;
      url: string;
      current_schema_sha256: string | null;
      current_descriptions_sha256: string | null;
      last_latency_ms: number | null;
      tool_count: number;
    }>();

  const list = rows.results || [];
  const matchedToolsByEndpoint = new Map<string, string[]>();

  if (hasTools && q && list.length > 0) {
    const epIds = list.map((r) => r.endpoint_id).filter(Boolean);
    if (epIds.length > 0) {
      const toolRows = await db
        .prepare(
          `SELECT endpoint_id, tool_name
           FROM service_tools
           WHERE endpoint_id IN (${epIds.map(() => '?').join(',')})
             AND (LOWER(tool_name) LIKE ? OR LOWER(description) LIKE ? OR LOWER(param_names) LIKE ?)
           ORDER BY CASE WHEN LOWER(tool_name) LIKE ? THEN 0 ELSE 1 END, tool_name ASC`,
        )
        .bind(...epIds, pat, pat, pat, pat)
        .all<{ endpoint_id: string; tool_name: string }>();

      for (const tr of toolRows.results || []) {
        const existing = matchedToolsByEndpoint.get(tr.endpoint_id) ?? [];
        if (existing.length < 8) {
          existing.push(tr.tool_name);
          matchedToolsByEndpoint.set(tr.endpoint_id, existing);
        }
      }
    }
  }

  return list.map(({ endpoint_id, ...r }) => ({
    ...r,
    tool_count: Number(r.tool_count ?? 0),
    matched_tools: matchedToolsByEndpoint.get(endpoint_id) ?? [],
    profile_url: `https://actionguard.ai/servers/${encodeURIComponent(r.slug)}`,
    proxy_url: buildZeroTrustProxyUrl(r.url, r.current_schema_sha256),
  }));
}
