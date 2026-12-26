import { type InspectionReport, runInspection } from '@actionguard/core';
import { INDEXNOW_HOST, submitToIndexNow } from './indexnow.js';
import { newServiceVisibility } from './owner-visibility.js';
import type { Env } from './types.js';

export const OFFICIAL_MCP_REGISTRY_URL = 'https://registry.modelcontextprotocol.io/v0/servers';
export const REGISTRY_CURSOR_R2_KEY = 'state/registry-cursor.json';

const FABRICATED_OR_LOCAL_HOST =
  /(?:^localhost$|\.local$|\.internal$|\.example$|\.invalid$|\.test$|\.mcp\.modelcontextprotocol\.io$|\.mcp\.io$|\.a2a\.agentic\.io$)/i;

interface RegistryRemote {
  type?: string;
  url?: string;
}

interface RegistryServerEntry {
  server?: {
    name?: string;
    title?: string | null;
    description?: string | null;
    version?: string | null;
    repository?: {
      url?: string | null;
    } | null;
    remotes?: RegistryRemote[] | null;
  };
  _meta?: {
    'io.modelcontextprotocol.registry/official'?: {
      isLatest?: boolean;
      status?: string;
    };
  };
}

interface RegistryResponse {
  servers?: RegistryServerEntry[];
  metadata?: {
    nextCursor?: string;
  };
}

export interface RegistryCandidate {
  registryName: string;
  displayName: string;
  domain: string;
  remoteUrl: string;
  repositoryUrl: string | null;
}

export interface SyncCatalogOptions {
  limit?: number;
  maxProbes?: number;
  cursor?: string;
  search?: string;
  fetchFn?: typeof fetch;
  inspectFn?: (url: string, options?: { fetchFn?: typeof fetch }) => Promise<InspectionReport>;
  persistReport?: (
    db: D1Database,
    report: InspectionReport,
    ownerFleet?: boolean,
  ) => Promise<{ serviceId: string; slug: string }>;
}

export interface SyncCatalogResult {
  scanned: number;
  probed: number;
  synced: number;
  skippedUnreachable: number;
  nextCursor: string | null;
  newSlugs: string[];
  total: number;
}

function isIpLiteral(hostname: string): boolean {
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) return true;
  if (hostname.includes(':') || hostname.startsWith('[')) return true;
  return false;
}

export function extractVerifiedCandidate(entry: RegistryServerEntry): RegistryCandidate | null {
  const officialMeta = entry._meta?.['io.modelcontextprotocol.registry/official'];
  if (officialMeta && officialMeta.isLatest === false) return null;
  if (officialMeta?.status && officialMeta.status !== 'active') return null;

  const srv = entry.server;
  if (!srv?.name || !Array.isArray(srv.remotes) || srv.remotes.length === 0) return null;

  const remote = srv.remotes.find(
    (r) =>
      (r?.type === 'streamable-http' || r?.type === 'sse') &&
      typeof r.url === 'string' &&
      r.url.startsWith('https://') &&
      !r.url.includes('{') &&
      !r.url.includes('}') &&
      !r.url.includes('$'),
  );
  if (!remote?.url) return null;

  let parsed: URL;
  try {
    parsed = new URL(remote.url);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:') return null;
  const domain = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (!domain || !domain.includes('.') || isIpLiteral(domain)) return null;
  if (FABRICATED_OR_LOCAL_HOST.test(domain)) return null;

  // Never ingest or surface owner-fleet domains from public registry sync
  if (newServiceVisibility(domain, false).listed === 0) return null;

  const rawTitle = (srv.title ?? '').trim();
  const fallbackTitle = srv.name.split('/').pop()?.trim() || domain;
  const displayName = (rawTitle || fallbackTitle).slice(0, 120);

  let repositoryUrl: string | null = null;
  const rawRepo = (srv.repository?.url ?? '').trim();
  if (rawRepo.startsWith('https://')) {
    try {
      repositoryUrl = new URL(rawRepo).toString();
    } catch {
      repositoryUrl = null;
    }
  }

  return {
    registryName: srv.name,
    displayName,
    domain,
    remoteUrl: parsed.toString(),
    repositoryUrl,
  };
}

export async function syncCrawlerCatalog(
  env: Env,
  options: SyncCatalogOptions = {},
): Promise<SyncCatalogResult> {
  if (!env.actionguard_db) {
    return {
      scanned: 0,
      probed: 0,
      synced: 0,
      skippedUnreachable: 0,
      nextCursor: null,
      newSlugs: [],
      total: 0,
    };
  }

  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const inspectFn = options.inspectFn ?? runInspection;
  const persistFn = options.persistReport ?? (await import('./index.js')).persistInspectionReport;

  const limit = Math.min(Math.max(options.limit ?? 30, 1), 100);
  const maxProbes = Math.min(Math.max(options.maxProbes ?? 6, 1), 15);

  const registryUrl = new URL(OFFICIAL_MCP_REGISTRY_URL);
  registryUrl.searchParams.set('limit', String(limit));
  if (options.cursor) registryUrl.searchParams.set('cursor', options.cursor);
  const trimmedSearch = (options.search ?? '').trim();
  // Official MCP Registry requires >= 3 non-whitespace characters for `search` (otherwise HTTP 422)
  if (trimmedSearch.length >= 3) {
    registryUrl.searchParams.set('search', trimmedSearch);
  }

  const res = await fetchFn(registryUrl.toString(), {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    throw new Error(`Official MCP Registry returned HTTP ${res.status}`);
  }

  const payload = (await res.json()) as RegistryResponse;
  const entries = Array.isArray(payload.servers) ? payload.servers : [];
  const nextCursor = payload.metadata?.nextCursor ?? null;

  const seenDomains = new Set<string>();
  const candidates: RegistryCandidate[] = [];
  for (const entry of entries) {
    const candidate = extractVerifiedCandidate(entry);
    if (!candidate || seenDomains.has(candidate.domain)) continue;
    seenDomains.add(candidate.domain);
    candidates.push(candidate);
  }

  const newSlugs: string[] = [];
  let probed = 0;
  let synced = 0;
  let skippedUnreachable = 0;

  for (const candidate of candidates) {
    if (probed >= maxProbes) break;

    const existing = await env.actionguard_db
      .prepare(
        `SELECT s.id, s.slug, s.display_name, s.canonical_domain, s.repository_url, e.last_checked_at
         FROM services s
         LEFT JOIN service_endpoints e ON e.service_id = s.id
         WHERE LOWER(s.canonical_domain) = ? OR s.slug = ?
         LIMIT 1`,
      )
      .bind(candidate.domain, candidate.domain)
      .first<{
        id: string;
        slug: string;
        display_name: string;
        canonical_domain: string;
        repository_url: string | null;
        last_checked_at: string | null;
      }>();

    // Skip domains already probed within the last 6 hours so subsequent runs advance cleanly,
    // while still backfilling Official MCP Registry title/repository metadata onto bare-domain rows.
    if (existing?.last_checked_at) {
      if (
        existing.display_name === existing.canonical_domain ||
        (!existing.repository_url && candidate.repositoryUrl)
      ) {
        await env.actionguard_db
          .prepare(
            `UPDATE services
             SET display_name = CASE WHEN display_name = canonical_domain THEN ? ELSE display_name END,
                 repository_url = COALESCE(repository_url, ?)
             WHERE id = ?`,
          )
          .bind(candidate.displayName, candidate.repositoryUrl, existing.id)
          .run();
      }
      const checkedMs = Date.parse(
        existing.last_checked_at.includes('T')
          ? existing.last_checked_at
          : `${existing.last_checked_at.replace(' ', 'T')}Z`,
      );
      if (!Number.isNaN(checkedMs) && Date.now() - checkedMs < 6 * 3600 * 1000) {
        continue;
      }
    }

    probed += 1;
    let report: InspectionReport;
    try {
      report = await inspectFn(candidate.remoteUrl, { fetchFn });
    } catch {
      skippedUnreachable += 1;
      continue;
    }

    const isReachableWithTools =
      report.score.grade !== 'F' &&
      !report.findings.some((f) => f.id === 'transport_unreachable') &&
      report.tools.length > 0 &&
      Boolean(report.hashes.schema_sha256);

    if (!isReachableWithTools) {
      skippedUnreachable += 1;
      continue;
    }

    if (env.actionguard_evidence && report.id) {
      try {
        await env.actionguard_evidence.put(
          `reports/${report.id}.json`,
          JSON.stringify(report, null, 2),
          { httpMetadata: { contentType: 'application/json' } },
        );
      } catch {
        // Non-fatal R2 write failure
      }
    }

    const saved = await persistFn(env.actionguard_db, report, false);

    // Enrich display_name (only if still equal to bare domain) and repository_url from registry metadata
    await env.actionguard_db
      .prepare(
        `UPDATE services
         SET display_name = CASE WHEN display_name = canonical_domain THEN ? ELSE display_name END,
             repository_url = COALESCE(repository_url, ?)
         WHERE id = ?`,
      )
      .bind(candidate.displayName, candidate.repositoryUrl, saved.serviceId)
      .run();

    synced += 1;
    if (!existing) {
      newSlugs.push(saved.slug);
    }
  }

  const countRow = await env.actionguard_db
    .prepare('SELECT COUNT(*) as count FROM services WHERE listed = 1')
    .first<{ count: number }>();

  return {
    scanned: entries.length,
    probed,
    synced,
    skippedUnreachable,
    nextCursor,
    newSlugs,
    total: countRow?.count ?? synced,
  };
}

export async function runScheduledRegistryDiscovery(
  env: Env,
  options: Pick<
    SyncCatalogOptions,
    'limit' | 'maxProbes' | 'fetchFn' | 'inspectFn' | 'persistReport'
  > & { notifyIndexNow?: boolean } = {},
): Promise<SyncCatalogResult> {
  let savedCursor: string | undefined;
  if (env.actionguard_evidence) {
    try {
      const obj = await env.actionguard_evidence.get(REGISTRY_CURSOR_R2_KEY);
      if (obj) {
        const parsed = await obj.json<{ nextCursor?: string | null }>();
        if (typeof parsed?.nextCursor === 'string' && parsed.nextCursor.trim().length > 0) {
          savedCursor = parsed.nextCursor.trim();
        }
      }
    } catch {
      savedCursor = undefined;
    }
  }

  const result = await syncCrawlerCatalog(env, {
    limit: options.limit ?? 40,
    maxProbes: options.maxProbes ?? 3,
    cursor: savedCursor,
    fetchFn: options.fetchFn,
    inspectFn: options.inspectFn,
    persistReport: options.persistReport,
  });

  if (env.actionguard_evidence) {
    try {
      await env.actionguard_evidence.put(
        REGISTRY_CURSOR_R2_KEY,
        JSON.stringify({
          previousCursor: savedCursor ?? null,
          nextCursor: result.nextCursor,
          updatedAt: new Date().toISOString(),
        }),
        { httpMetadata: { contentType: 'application/json' } },
      );
    } catch {
      // Non-fatal R2 cursor persistence error
    }
  }

  if (options.notifyIndexNow && result.newSlugs.length > 0) {
    const newUrls = [
      `https://${INDEXNOW_HOST}/index`,
      `https://${INDEXNOW_HOST}/sitemap.xml`,
      ...result.newSlugs.map(
        (slug) => `https://${INDEXNOW_HOST}/servers/${encodeURIComponent(slug)}`,
      ),
    ];
    await submitToIndexNow(env, newUrls).catch(() => null);
  }

  return result;
}
