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
  profile_url: string;
}

const VALID_GRADES = new Set(['A+', 'A', 'B', 'C', 'D', 'verified', 'all']);

export async function resolveTrustedServers(
  db: D1Database,
  opts: { query?: string; grade?: string; limit?: number } = {},
): Promise<ResolvedServerMatch[]> {
  const q = (opts.query ?? '').trim().slice(0, 80);
  const rawGrade = (opts.grade ?? '').trim();
  const grade = VALID_GRADES.has(rawGrade) ? rawGrade : '';
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 10) || 10, 1), 50);

  const whereParts: string[] = [
    's.listed = 1',
    "s.overall_grade NOT IN ('F', 'Unreachable')",
    "(e.last_status IS NULL OR e.last_status != 'down')",
  ];
  const args: unknown[] = [];

  if (q) {
    const pat = `%${q.toLowerCase()}%`;
    whereParts.push(
      '(LOWER(s.display_name) LIKE ? OR LOWER(s.canonical_domain) LIKE ? OR LOWER(s.slug) LIKE ?)',
    );
    args.push(pat, pat, pat);
  }

  if (grade === 'verified') {
    whereParts.push("s.verification_tier = 'Domain Verified'");
  } else if (grade && grade !== 'all') {
    whereParts.push('s.overall_grade = ?');
    args.push(grade);
  } else if (!q && !grade) {
    whereParts.push("s.overall_grade IN ('A+', 'A')");
  }

  const rows = await db
    .prepare(
      `SELECT s.id, s.slug, s.display_name, s.canonical_domain, s.overall_grade, s.verification_tier,
              e.url, e.current_schema_sha256, e.current_descriptions_sha256, e.last_latency_ms
       FROM services s
       JOIN service_endpoints e ON s.id = e.service_id
       WHERE ${whereParts.join(' AND ')}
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
         COALESCE(e.last_latency_ms, 999999) ASC
       LIMIT ?`,
    )
    .bind(...args, limit)
    .all<{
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
    }>();

  return (rows.results || []).map((r) => ({
    ...r,
    profile_url: `https://actionguard.ai/servers/${encodeURIComponent(r.slug)}`,
  }));
}
