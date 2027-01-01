import type { IndexedToolMatch } from './tools-search.js';

function buildToolsQueryHref(params: { q?: string; grade?: string; page?: number }): string {
  const sp = new URLSearchParams();
  if (params.q) sp.set('q', params.q);
  if (params.grade) sp.set('grade', params.grade);
  if (params.page && params.page > 1) sp.set('page', String(params.page));
  const qs = sp.toString();
  return qs ? `/tools?${qs}` : '/tools';
}

export function renderToolsExplorerHtml(data: {
  tools: IndexedToolMatch[];
  totalTools: number;
  filteredCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
  q: string;
  grade: string;
}): string {
  const { tools, totalTools, filteredCount, page, pageSize, totalPages, q, grade } = data;
  const rangeStart = filteredCount === 0 ? 0 : (page - 1) * pageSize + 1;
  const rangeEnd = Math.min((page - 1) * pageSize + tools.length, filteredCount);

  const filterChips: Array<{ label: string; value: string }> = [
    { label: 'All Tools', value: '' },
    { label: '⭐ Domain Verified', value: 'verified' },
    { label: 'Grade A+', value: 'A+' },
    { label: 'Grade A', value: 'A' },
    { label: 'Grade B', value: 'B' },
  ];

  const sampleCapabilities = ['search', 'github', 'weather', 'database', 'browser', 'docs'];

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>MCP Tool Capability Explorer (${totalTools.toLocaleString()} Verified Tools) | ActionGuard.ai</title>
  <meta name="description" content="Search ${totalTools.toLocaleString()} verified Model Context Protocol (MCP) tools by capability, description, and input parameters with pinned SHA-256 schema digests.">
  <link rel="canonical" href="https://actionguard.ai/tools" />
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600&display=swap" rel="stylesheet">
  <style>
    :root {
      --bg: #090d16;
      --card-bg: #111827;
      --border: #1f2937;
      --text: #f9fafb;
      --text-muted: #9ca3af;
      --blue: #3b82f6;
      --green: #10b981;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      background: var(--bg);
      color: var(--text);
      font-family: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif;
      min-height: 100vh;
      display: flex;
      flex-direction: column;
    }
    header {
      padding: 20px 32px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      border-bottom: 1px solid var(--border);
      flex-wrap: wrap;
      gap: 12px;
    }
    .logo {
      font-size: 20px;
      font-weight: 800;
      color: #fff;
      text-decoration: none;
    }
    .logo span {
      background: linear-gradient(135deg, #3b82f6, #60a5fa);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
    }
    main {
      flex: 1;
      max-width: 1080px;
      margin: 0 auto;
      padding: 48px 24px 80px;
      width: 100%;
    }
    .hero { margin-bottom: 28px; }
    .hero h1 { font-size: 36px; font-weight: 800; margin-bottom: 8px; letter-spacing: -1px; }
    .hero p { font-size: 16px; color: var(--text-muted); max-width: 760px; line-height: 1.5; }
    .tool-list {
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .tool-card {
      background: var(--card-bg);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 20px 22px;
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 20px;
      flex-wrap: wrap;
      transition: border-color 0.15s;
    }
    .tool-card:hover {
      border-color: rgba(59, 130, 246, 0.45);
    }
    .tool-name {
      font-family: 'JetBrains Mono', monospace;
      font-size: 15px;
      font-weight: 700;
      color: #93c5fd;
      background: rgba(59, 130, 246, 0.12);
      border: 1px solid rgba(59, 130, 246, 0.28);
      padding: 3px 10px;
      border-radius: 6px;
    }
    .param-pill {
      font-family: 'JetBrains Mono', monospace;
      font-size: 11px;
      color: #cbd5e1;
      background: #020617;
      border: 1px solid var(--border);
      padding: 2px 8px;
      border-radius: 9999px;
    }
    .grade-pill {
      display: inline-block;
      font-size: 12px;
      font-weight: 800;
      padding: 3px 9px;
      border-radius: 6px;
    }
    .grade-A, .grade-Ap { background: rgba(16, 185, 129, 0.15); color: #34d399; }
    .grade-B { background: rgba(59, 130, 246, 0.15); color: #60a5fa; }
    .grade-C { background: rgba(245, 158, 11, 0.15); color: #fbbf24; }
    .grade-D, .grade-F { background: rgba(239, 68, 68, 0.15); color: #f87171; }
    footer {
      border-top: 1px solid var(--border);
      padding: 24px 32px;
      text-align: center;
      font-size: 13px;
      color: var(--text-muted);
    }
  </style>
</head>
<body>
  <header>
    <a href="/" class="logo">Action<span>Guard</span>.ai</a>
    <div style="display:flex;gap:16px;align-items:center;flex-wrap:wrap;">
      <a href="/index" style="color:var(--text-muted);text-decoration:none;font-size:14px;font-weight:600;">Reliability Index</a>
      <a href="/tools" style="color:#60a5fa;text-decoration:none;font-size:14px;font-weight:700;">Tool Explorer</a>
      <a href="/diff" style="color:var(--text-muted);text-decoration:none;font-size:14px;font-weight:600;">Diff Inspector</a>
      <a href="/status" style="color:var(--text-muted);text-decoration:none;font-size:14px;font-weight:600;">Status</a>
      <a href="/connect" style="color:var(--text-muted);text-decoration:none;font-size:14px;font-weight:600;">Connect</a>
      <a href="/docs" style="color:var(--text-muted);text-decoration:none;font-size:14px;font-weight:600;">Docs</a>
    </div>
  </header>

  <main>
    <div class="hero">
      <h1>MCP Tool Capability Explorer (${totalTools.toLocaleString()} Verified Tools)</h1>
      <p>Discover individual Model Context Protocol tools across verified public servers, inspect their input parameters and edge latency, and lock their cryptographic SHA-256 schema contracts before connecting your agents.</p>
    </div>

    <div style="display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap;margin-bottom:14px;">
      <form method="GET" action="/tools" style="display:flex;gap:8px;flex:1;min-width:280px;max-width:520px;">
        ${grade ? `<input type="hidden" name="grade" value="${escapeHtml(grade)}" />` : ''}
        <input
          type="search"
          name="q"
          value="${escapeHtml(q)}"
          placeholder="Search tool capability, description, or parameter (e.g. weather, sql, search)..."
          style="flex:1;background:#111827;border:1px solid var(--border);color:#fff;padding:10px 14px;border-radius:8px;font-size:13px;font-family:inherit;"
        />
        <button
          type="submit"
          style="background:#2563eb;border:none;color:#fff;padding:10px 18px;border-radius:8px;font-size:13px;font-weight:700;cursor:pointer;"
        >Search Tools</button>
        ${
          q || grade
            ? `<a href="/tools" style="display:inline-flex;align-items:center;color:var(--text-muted);text-decoration:none;font-size:13px;padding:0 8px;">Reset</a>`
            : ''
        }
      </form>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        ${filterChips
          .map((chip) => {
            const isActive = grade === chip.value;
            return `<a href="${buildToolsQueryHref({ q, grade: chip.value, page: 1 })}" style="text-decoration:none;font-size:12px;font-weight:700;padding:7px 12px;border-radius:8px;border:1px solid ${isActive ? '#3b82f6' : 'var(--border)'};background:${isActive ? 'rgba(59,130,246,0.18)' : '#111827'};color:${isActive ? '#93c5fd' : 'var(--text-muted)'};">${escapeHtml(chip.label)}</a>`;
          })
          .join('')}
      </div>
    </div>

    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:20px;font-size:12px;color:var(--text-muted);">
      <span>Popular capabilities:</span>
      ${sampleCapabilities
        .map(
          (cap) =>
            `<a href="${buildToolsQueryHref({ q: cap, grade, page: 1 })}" style="text-decoration:none;color:#93c5fd;background:rgba(255,255,255,0.04);border:1px solid var(--border);padding:3px 10px;border-radius:9999px;">${escapeHtml(cap)}</a>`,
        )
        .join('')}
    </div>

    <div style="display:flex;justify-content:space-between;align-items:center;font-size:13px;color:var(--text-muted);margin-bottom:14px;flex-wrap:wrap;gap:8px;">
      <span>${filteredCount > 0 ? `Showing ${rangeStart}&ndash;${rangeEnd} of ${filteredCount.toLocaleString()}${filteredCount !== totalTools ? ` matching (${totalTools.toLocaleString()} total)` : ' indexed'} MCP tools` : 'No matching MCP tools found'}</span>
      <a href="/api/tools${q ? `?q=${encodeURIComponent(q)}` : ''}" style="color:#60a5fa;text-decoration:none;font-family:'JetBrains Mono',monospace;font-size:12px;">JSON API: /api/tools &rarr;</a>
    </div>

    <div class="tool-list">
      ${
        tools.length === 0
          ? `<div style="background:var(--card-bg);border:1px solid var(--border);border-radius:12px;padding:40px;text-align:center;color:var(--text-muted);">No tools matched your query. <a href="/tools" style="color:#60a5fa;">Browse all verified tools &rarr;</a></div>`
          : tools
              .map((t) => {
                const gradeClass =
                  t.server.overall_grade === 'A+' ? 'grade-Ap' : `grade-${t.server.overall_grade}`;
                const params = t.param_names
                  ? t.param_names
                      .split(',')
                      .map((p) => p.trim())
                      .filter(Boolean)
                  : [];
                const pinShort = t.server.schema_sha256
                  ? `${t.server.schema_sha256.slice(0, 12)}...`
                  : null;
                return `
      <div class="tool-card">
        <div style="flex:1;min-width:260px;">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px;">
            <span class="tool-name">${escapeHtml(t.tool_name)}</span>
            <span class="grade-pill ${gradeClass}">Grade ${escapeHtml(t.server.overall_grade)}</span>
            ${
              t.server.verification_tier === 'Domain Verified'
                ? '<span style="font-size:11px;font-weight:700;color:#fcd34d;background:rgba(245,158,11,0.14);border:1px solid rgba(245,158,11,0.3);padding:2px 8px;border-radius:9999px;">Domain Verified</span>'
                : ''
            }
            ${
              typeof t.server.latency_ms === 'number' && t.server.latency_ms > 0
                ? `<span style="font-family:'JetBrains Mono',monospace;font-size:11px;color:#34d399;">⚡ ${t.server.latency_ms}ms</span>`
                : ''
            }
          </div>
          <p style="font-size:13.5px;color:#d1d5db;line-height:1.5;margin-bottom:10px;">
            ${t.description ? escapeHtml(t.description) : '<span style="color:var(--text-muted);font-style:italic;">No tool description declared.</span>'}
          </p>
          ${
            params.length > 0
              ? `<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                  <span style="font-size:11px;color:var(--text-muted);font-weight:600;">Inputs:</span>
                  ${params.map((p) => `<span class="param-pill">${escapeHtml(p)}</span>`).join('')}
                </div>`
              : ''
          }
        </div>
        <div style="display:flex;flex-direction:column;align-items:flex-end;gap:8px;min-width:210px;">
          <a href="/servers/${encodeURIComponent(t.server.slug)}" style="color:#fff;font-weight:700;font-size:14px;text-decoration:none;">
            ${escapeHtml(t.server.display_name)} &rarr;
          </a>
          <div style="font-family:'JetBrains Mono',monospace;font-size:11px;color:var(--text-muted);">
            ${escapeHtml(t.server.canonical_domain)}${pinShort ? ` &bull; pin:${escapeHtml(pinShort)}` : ''}
          </div>
          <div style="display:flex;gap:8px;margin-top:4px;">
            <a href="/connect/${encodeURIComponent(t.server.slug)}" style="background:#2563eb;color:#fff;text-decoration:none;padding:6px 12px;border-radius:6px;font-size:12px;font-weight:700;">
              🔌 Lock &amp; Connect
            </a>
            <a href="/servers/${encodeURIComponent(t.server.slug)}" style="background:#1e293b;border:1px solid var(--border);color:#93c5fd;text-decoration:none;padding:6px 12px;border-radius:6px;font-size:12px;font-weight:600;">
              Profile
            </a>
          </div>
        </div>
      </div>`;
              })
              .join('')
      }
    </div>

    ${
      totalPages > 1
        ? `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-top:24px;gap:12px;flex-wrap:wrap;">
      <div>
        ${
          page > 1
            ? `<a href="${buildToolsQueryHref({ q, grade, page: page - 1 })}" style="background:#111827;border:1px solid var(--border);color:#93c5fd;text-decoration:none;padding:8px 16px;border-radius:8px;font-size:13px;font-weight:700;">&larr; Previous Page</a>`
            : `<span style="color:#4b5563;font-size:13px;">&larr; Previous Page</span>`
        }
      </div>
      <span style="font-size:13px;color:var(--text-muted);font-weight:600;">Page ${page} of ${totalPages}</span>
      <div>
        ${
          page < totalPages
            ? `<a href="${buildToolsQueryHref({ q, grade, page: page + 1 })}" style="background:#111827;border:1px solid var(--border);color:#93c5fd;text-decoration:none;padding:8px 16px;border-radius:8px;font-size:13px;font-weight:700;">Next Page &rarr;</a>`
            : `<span style="color:#4b5563;font-size:13px;">Next Page &rarr;</span>`
        }
      </div>
    </div>`
        : ''
    }
  </main>

  <footer>
    ActionGuard.ai &bull; Capability-Level Zero-Trust Discovery &amp; Schema Pinning &bull; <a href="/llms.txt" style="color:var(--text-muted);">llms.txt</a> &bull; <a href="/sitemap.xml" style="color:var(--text-muted);">Sitemap</a>
  </footer>
</body>
</html>`;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
