export function renderRobotsTxt(): string {
  return `User-agent: *
Allow: /
Allow: /index
Allow: /tools
Allow: /connect
Allow: /leaderboard
Allow: /servers/
Allow: /docs/
Allow: /badge/
Allow: /llms.txt
Allow: /llms-full.txt
Disallow: /api/

Sitemap: https://actionguard.ai/sitemap.xml
`;
}

export function renderSitemapXml(
  services: Array<{ slug: string; created_at: string; last_checked_at?: string | null }>,
): string {
  const staticUrls = [
    { loc: 'https://actionguard.ai/', priority: '1.0', changefreq: 'daily' },
    { loc: 'https://actionguard.ai/index', priority: '0.9', changefreq: 'hourly' },
    { loc: 'https://actionguard.ai/tools', priority: '0.9', changefreq: 'hourly' },
    { loc: 'https://actionguard.ai/connect', priority: '0.8', changefreq: 'weekly' },
    { loc: 'https://actionguard.ai/diff', priority: '0.9', changefreq: 'daily' },
    { loc: 'https://actionguard.ai/status', priority: '0.9', changefreq: 'hourly' },
    { loc: 'https://actionguard.ai/feed.xml', priority: '0.8', changefreq: 'hourly' },
    { loc: 'https://actionguard.ai/pricing', priority: '0.9', changefreq: 'weekly' },
    { loc: 'https://actionguard.ai/playground', priority: '0.9', changefreq: 'daily' },
    { loc: 'https://actionguard.ai/verify', priority: '0.8', changefreq: 'weekly' },
    { loc: 'https://actionguard.ai/docs', priority: '0.8', changefreq: 'weekly' },
    { loc: 'https://actionguard.ai/llms.txt', priority: '0.8', changefreq: 'daily' },
    { loc: 'https://actionguard.ai/llms-full.txt', priority: '0.7', changefreq: 'daily' },
    { loc: 'https://actionguard.ai/docs/change-check', priority: '0.8', changefreq: 'weekly' },
    { loc: 'https://actionguard.ai/docs/mcp-schema-drift', priority: '0.8', changefreq: 'weekly' },
    {
      loc: 'https://actionguard.ai/docs/zero-trust-proxy',
      priority: '0.8',
      changefreq: 'weekly',
    },
    {
      loc: 'https://actionguard.ai/docs/github-pr-gate',
      priority: '0.8',
      changefreq: 'weekly',
    },
    {
      loc: 'https://actionguard.ai/docs/a2a-agent-card-generator',
      priority: '0.8',
      changefreq: 'weekly',
    },
    { loc: 'https://actionguard.ai/docs/dns-aid-setup', priority: '0.8', changefreq: 'weekly' },
  ];

  let xml = `<?xml version="1.0" encoding="UTF-8"?>\n`;
  xml += `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n`;

  for (const u of staticUrls) {
    xml += '  <url>\n';
    xml += `    <loc>${u.loc}</loc>\n`;
    xml += `    <changefreq>${u.changefreq}</changefreq>\n`;
    xml += `    <priority>${u.priority}</priority>\n`;
    xml += '  </url>\n';
  }

  for (const s of services) {
    const rawTs = s.last_checked_at || s.created_at || '';
    const isoMatch = /^(\d{4}-\d{2}-\d{2})/.exec(rawTs);
    xml += '  <url>\n';
    xml += `    <loc>https://actionguard.ai/servers/${encodeURIComponent(s.slug)}</loc>\n`;
    if (isoMatch) {
      xml += `    <lastmod>${isoMatch[1]}</lastmod>\n`;
    }
    xml += '    <changefreq>daily</changefreq>\n';
    xml += '    <priority>0.7</priority>\n';
    xml += '  </url>\n';
  }

  xml += '</urlset>';
  return xml;
}

export function generateAppJsonLd(): string {
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: 'ActionGuard.ai',
    headline: 'SSL Labs for AI Agents & MCP Servers',
    description:
      'Evidence-first verification, reliability monitoring, and schema drift detection for Model Context Protocol and Agent2Agent services.',
    applicationCategory: 'DeveloperApplication',
    operatingSystem: 'Cloud',
    url: 'https://actionguard.ai',
    offers: {
      '@type': 'Offer',
      price: '0',
      priceCurrency: 'USD',
    },
    author: {
      '@type': 'Organization',
      name: 'ActionGuard.ai',
      url: 'https://actionguard.ai',
    },
  };
  return JSON.stringify(jsonLd);
}

export function generateServerJsonLd(service: {
  display_name: string;
  canonical_domain: string;
  overall_grade: string;
  repository_url?: string;
}): string {
  const repoUrl = service.repository_url?.startsWith('https://')
    ? service.repository_url
    : `https://${service.canonical_domain}`;
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'SoftwareSourceCode',
    name: `${service.display_name} MCP Server`,
    description: `Health status, schema verification, and latency benchmarks for ${service.display_name} (${service.canonical_domain}).`,
    codeRepository: repoUrl,
    programmingLanguage: 'JSON-RPC 2.0',
  };
  return JSON.stringify(jsonLd);
}
