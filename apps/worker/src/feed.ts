export interface FeedItem {
  title: string;
  link: string;
  description: string;
  pubDate: string;
  guid: string;
}

export interface TimestampedFeedItem extends FeedItem {
  sortMs: number;
  isDrift?: boolean;
}

export function normalizeSqliteUtc(raw: string): Date {
  const iso = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`;
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

export async function queryListedFeedDriftItems(db: D1Database): Promise<TimestampedFeedItem[]> {
  try {
    const rows = await db
      .prepare(
        `SELECT d.id, d.detected_at, d.severity, d.change_type, d.summary_json,
                s.slug, s.display_name, s.canonical_domain
         FROM drift_events d
         JOIN service_endpoints ep ON d.endpoint_id = ep.id
         JOIN services s ON ep.service_id = s.id
         WHERE s.listed = 1
         ORDER BY d.detected_at DESC
         LIMIT 25`,
      )
      .all<{
        id: string;
        detected_at: string;
        severity: string;
        change_type: string;
        summary_json: string;
        slug: string;
        display_name: string;
        canonical_domain: string;
      }>();

    const out: TimestampedFeedItem[] = [];
    for (const row of rows.results || []) {
      const dt = normalizeSqliteUtc(row.detected_at);
      let hashDetail = '';
      try {
        const summary = JSON.parse(row.summary_json) as {
          previousSchemaHash?: string;
          newSchemaHash?: string;
          from_schema?: string;
          to_schema?: string;
          previousDescHash?: string;
          newDescHash?: string;
        };
        const oldSchema = summary.previousSchemaHash ?? summary.from_schema;
        const newSchema = summary.newSchemaHash ?? summary.to_schema;
        if (oldSchema && newSchema && oldSchema !== newSchema) {
          hashDetail = ` Schema SHA-256 changed from ${oldSchema.slice(0, 12)}... to ${newSchema.slice(0, 12)}...`;
        } else if (
          summary.previousDescHash &&
          summary.newDescHash &&
          summary.previousDescHash !== summary.newDescHash
        ) {
          hashDetail = ` Descriptions SHA-256 changed from ${summary.previousDescHash.slice(0, 12)}... to ${summary.newDescHash.slice(0, 12)}...`;
        }
      } catch {
        // Ignore malformed summary_json
      }

      const prefix =
        row.severity === 'breaking' ? 'Breaking Schema Drift' : 'Prompt / Metadata Drift Warning';
      out.push({
        title: `${prefix}: ${row.display_name} (${row.change_type})`,
        link: `https://actionguard.ai/servers/${row.slug}`,
        description: `Detected ${row.change_type} (${row.severity}) on ${row.canonical_domain}.${hashDetail}`,
        pubDate: dt.toUTCString(),
        guid: row.id.startsWith('drift_') ? row.id : `drift_${row.id}`,
        sortMs: dt.getTime(),
        isDrift: true,
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function renderRssFeedXml(items: FeedItem[], monitoredCount?: number): string {
  const buildDate = new Date().toUTCString();
  const scopeLabel =
    typeof monitoredCount === 'number' && monitoredCount > 0
      ? `across ${monitoredCount} monitored Model Context Protocol (MCP) ${monitoredCount === 1 ? 'server' : 'servers'}`
      : 'across monitored Model Context Protocol (MCP) servers';

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>ActionGuard &bull; MCP Ecosystem Schema Drift &amp; Integrity Feed</title>
    <link>https://actionguard.ai/status</link>
    <description>Real-time schema alterations, breaking parameter mutations, and security audit updates ${scopeLabel}.</description>
    <language>en-us</language>
    <lastBuildDate>${buildDate}</lastBuildDate>
    <atom:link href="https://actionguard.ai/feed.xml" rel="self" type="application/rss+xml"/>
    ${items
      .map(
        (item) => `
    <item>
      <title><![CDATA[${item.title}]]></title>
      <link>${item.link}</link>
      <description><![CDATA[${item.description}]]></description>
      <pubDate>${item.pubDate}</pubDate>
      <guid isPermaLink="false">${item.guid}</guid>
    </item>`,
      )
      .join('')}
  </channel>
</rss>`;
}
