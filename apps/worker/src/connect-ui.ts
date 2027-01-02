export type SupportedIde = 'claude' | 'cursor' | 'vscode' | 'zed' | 'windsurf' | 'claude-code';
export type ProxyPinMode = 'header' | 'query';

export function buildZeroTrustProxyUrl(url: string, pinnedHash?: string | null): string {
  const sp = new URLSearchParams({ target: url });
  if (pinnedHash?.trim()) {
    sp.set('pin', pinnedHash.trim());
  }
  return `https://actionguard.ai/v1/proxy?${sp.toString()}`;
}

export function generateIdeConfig(
  ide: SupportedIde,
  service: {
    slug: string;
    name: string;
    url: string;
    pinnedHash?: string | null;
  },
  useProxy = true,
  pinMode: ProxyPinMode = 'header',
): string {
  const rawUpstream = service.url || `https://${service.slug}.example.com/mcp`;
  const targetUrl = !useProxy
    ? rawUpstream
    : pinMode === 'query'
      ? buildZeroTrustProxyUrl(rawUpstream, service.pinnedHash)
      : `https://actionguard.ai/proxy/${service.slug}`;

  const headers: Record<string, string> = {};
  if (useProxy && pinMode === 'header' && service.pinnedHash) {
    headers['x-actionguard-pin'] = service.pinnedHash;
  }

  switch (ide) {
    case 'claude':
    case 'cursor':
      return JSON.stringify(
        {
          mcpServers: {
            [service.slug]: {
              url: targetUrl,
              ...(Object.keys(headers).length > 0 ? { headers } : {}),
            },
          },
        },
        null,
        2,
      );

    case 'vscode':
      return JSON.stringify(
        {
          'mcp.servers': {
            [service.slug]: {
              url: targetUrl,
              ...(Object.keys(headers).length > 0 ? { headers } : {}),
            },
          },
        },
        null,
        2,
      );

    case 'zed':
      return JSON.stringify(
        {
          context_servers: {
            [service.slug]: {
              endpoint: targetUrl,
              ...(Object.keys(headers).length > 0 ? { headers } : {}),
            },
          },
        },
        null,
        2,
      );

    case 'windsurf':
      return JSON.stringify(
        {
          mcpServers: {
            [service.slug]: {
              serverUrl: targetUrl,
              ...(Object.keys(headers).length > 0 ? { headers } : {}),
            },
          },
        },
        null,
        2,
      );

    case 'claude-code': {
      const cliUrl = useProxy
        ? buildZeroTrustProxyUrl(rawUpstream, service.pinnedHash)
        : rawUpstream;
      return `claude mcp add --transport http ${service.slug} "${cliUrl}"`;
    }
  }
}

export function renderConnectHtml(service?: {
  slug: string;
  name: string;
  url: string;
  pinnedHash?: string | null;
}): string {
  const initialSlug = service?.slug || 'actionguard.ai';
  const initialName = service?.name || 'ActionGuard Protocol Inspector';
  const initialUrl = service?.url || 'https://actionguard.ai/mcp';
  const initialPin =
    service?.pinnedHash !== undefined
      ? service.pinnedHash
      : '8370aecfd54e912780a2a10a4b2b9270c2006922eb9c3b6c3032a60c0d31b893';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Connect AI Agent Client | ActionGuard.ai</title>
  <meta name="description" content="Generate 1-click MCP configurations for Claude Desktop, Cursor, VS Code, Zed, Windsurf, and Claude Code with Zero-Trust schema drift and prompt-poisoning lock.">
  <link rel="canonical" href="https://actionguard.ai/connect" />
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet">
  <style>
    :root {
      --bg: #090d16;
      --card-bg: #111827;
      --border: #1f2937;
      --text: #f9fafb;
      --text-muted: #9ca3af;
      --accent: #3b82f6;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      background: var(--bg);
      color: var(--text);
      font-family: 'Plus Jakarta Sans', sans-serif;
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
    .logo { font-size: 20px; font-weight: 800; color: #fff; text-decoration: none; }
    .logo span { background: linear-gradient(135deg, #3b82f6, #60a5fa); -webkit-background-clip: text; -webkit-text-fill-color: transparent; }
    main {
      flex: 1;
      max-width: 880px;
      margin: 0 auto;
      padding: 48px 24px 80px;
      width: 100%;
    }
    .card {
      background: var(--card-bg);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 32px;
      margin-top: 24px;
    }
    .tab-btn {
      background: #1e293b;
      border: 1px solid var(--border);
      color: var(--text-muted);
      padding: 8px 16px;
      border-radius: 8px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.15s;
    }
    .tab-btn.active {
      background: #2563eb;
      color: #fff;
      border-color: #2563eb;
    }
    pre {
      background: #020617;
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 20px;
      font-family: 'JetBrains Mono', monospace;
      font-size: 13px;
      color: #93c5fd;
      overflow-x: auto;
      margin-top: 16px;
    }
    .toggle-box {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 12px;
      margin-top: 18px;
      padding: 14px 16px;
      background: rgba(16, 185, 129, 0.08);
      border: 1px solid rgba(16, 185, 129, 0.3);
      border-radius: 8px;
      font-size: 13px;
      color: #34d399;
    }
    footer { border-top: 1px solid var(--border); padding: 24px; text-align: center; font-size: 13px; color: var(--text-muted); }
  </style>
</head>
<body>
  <header>
    <a href="/" class="logo">Action<span>Guard</span>.ai</a>
    <div style="display:flex;gap:16px;align-items:center;flex-wrap:wrap;">
      <a href="/index" style="color:var(--text-muted);text-decoration:none;font-size:14px;font-weight:600;">Reliability Index</a>
      <a href="/tools" style="color:var(--text-muted);text-decoration:none;font-size:14px;font-weight:600;">Tool Explorer</a>
      <a href="/diff" style="color:var(--text-muted);text-decoration:none;font-size:14px;font-weight:600;">Diff Inspector</a>
      <a href="/status" style="color:var(--text-muted);text-decoration:none;font-size:14px;font-weight:600;">Status</a>
    </div>
  </header>

  <main>
    <h1 style="font-size:32px;font-weight:800;letter-spacing:-1px;margin-bottom:8px;">1-Click Agent Client Configurator</h1>
    <p style="color:var(--text-muted);font-size:15px;">Generate ready-to-paste MCP client configurations for Claude Desktop, Cursor, VS Code, Zed, Windsurf, and Claude Code with Zero-Trust schema lock (<code style="color:#93c5fd;">HTTP 423 Locked</code> on upstream drift or prompt poisoning).</p>

    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:16px;margin-bottom:20px;">
        <div>
          <label style="display:block;font-size:12px;font-weight:700;color:var(--text-muted);margin-bottom:6px;text-transform:uppercase;">Selected MCP Server Service</label>
          <div id="selectedServerTitle" style="font-size:16px;font-weight:700;color:#fff;">${escapeHtml(initialName)} (<code style="font-family:'JetBrains Mono',monospace;color:#60a5fa;font-size:14px;">${escapeHtml(initialSlug)}</code>)</div>
          <div id="selectedPinBadge" style="margin-top:6px;font-family:'JetBrains Mono',monospace;font-size:11.5px;color:var(--text-muted);">
            ${initialPin ? `🔒 Pinned SHA-256: ${escapeHtml(initialPin.slice(0, 20))}...` : '⚠️ Unpinned endpoint (run inspection to record SHA-256 pin)'}
          </div>
        </div>
        <div style="display:flex;gap:8px;align-items:center;">
          <input id="serverLookupInput" type="search" placeholder="Switch server (e.g. compare.ac)..." style="background:#020617;border:1px solid var(--border);color:#fff;padding:8px 12px;border-radius:8px;font-size:12.5px;min-width:210px;" />
          <button type="button" class="tab-btn" onclick="lookupServer()">Load</button>
        </div>
      </div>

      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px;">
        <button class="tab-btn active" onclick="selectTab('claude', this)">Claude Desktop</button>
        <button class="tab-btn" onclick="selectTab('cursor', this)">Cursor</button>
        <button class="tab-btn" onclick="selectTab('vscode', this)">VS Code</button>
        <button class="tab-btn" onclick="selectTab('zed', this)">Zed</button>
        <button class="tab-btn" onclick="selectTab('windsurf', this)">Windsurf</button>
        <button class="tab-btn" onclick="selectTab('claude-code', this)">Claude Code CLI</button>
      </div>

      <div class="toggle-box">
        <div style="display:flex;align-items:center;gap:10px;">
          <input type="checkbox" id="useProxyToggle" checked onchange="updateSnippet()" />
          <label for="useProxyToggle" style="cursor:pointer;font-weight:600;">
            🛡️ Enable Zero-Trust Schema Lock (Blocks upstream drift with HTTP 423 &amp; filters adversarial prompt injection)
          </label>
        </div>
        <select id="pinModeSelect" onchange="updateSnippet()" style="background:#020617;border:1px solid rgba(16,185,129,0.4);color:#a7f3d0;padding:6px 10px;border-radius:6px;font-size:12px;font-family:'JetBrains Mono',monospace;">
          <option value="query">URL Lock (/v1/proxy?target=&amp;pin= — Universal)</option>
          <option value="header">Header Lock (/proxy/:slug + x-actionguard-pin)</option>
        </select>
      </div>

      <div style="position:relative;margin-top:16px;">
        <pre id="configCode"></pre>
        <button id="copyConfigBtn" onclick="copySnippet(this)" style="position:absolute;top:12px;right:12px;background:#2563eb;color:#fff;border:none;padding:6px 14px;border-radius:6px;font-size:12px;font-weight:700;cursor:pointer;">
          Copy Config
        </button>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-top:10px;">
        <div id="filePathInfo" style="font-size:12px;color:var(--text-muted);"></div>
        <a id="viewServerProfileLink" href="/servers/${encodeURIComponent(initialSlug)}" style="font-size:12px;color:#60a5fa;text-decoration:none;font-weight:600;">View Server Profile &amp; Tools &rarr;</a>
      </div>
    </div>
  </main>

  <footer>
    ActionGuard.ai &bull; Continuous Zero-Trust Security for AI Agents &bull; <a href="/tools" style="color:var(--text-muted);">Tool Explorer</a> &bull; <a href="/sitemap.xml" style="color:var(--text-muted);">Sitemap</a>
  </footer>

  <script>
    const service = {
      slug: ${JSON.stringify(initialSlug)},
      name: ${JSON.stringify(initialName)},
      url: ${JSON.stringify(initialUrl)},
      pinnedHash: ${JSON.stringify(initialPin)}
    };

    let activeIde = 'claude';

    const pathMap = {
      claude: 'Paste into: ~/Library/Application Support/Claude/claude_desktop_config.json (macOS)',
      cursor: 'Paste into: .cursor/mcp.json or Cursor MCP Settings',
      vscode: 'Paste into: .vscode/mcp.json or .vscode/settings.json',
      zed: 'Paste into: ~/.config/zed/settings.json',
      windsurf: 'Paste into: ~/.codeium/windsurf/mcp_config.json',
      'claude-code': 'Run in your project terminal to register with Claude Code CLI'
    };

    function buildQueryProxyUrl(url, pin) {
      const sp = new URLSearchParams({ target: url });
      if (pin) sp.set('pin', pin);
      return 'https://actionguard.ai/v1/proxy?' + sp.toString();
    }

    function updateSnippet() {
      const useProxy = document.getElementById('useProxyToggle').checked;
      const pinModeEl = document.getElementById('pinModeSelect');
      pinModeEl.disabled = !useProxy || activeIde === 'claude-code';
      const pinMode = pinModeEl.value;

      const targetUrl = !useProxy
        ? service.url
        : (pinMode === 'query' || activeIde === 'claude-code')
          ? buildQueryProxyUrl(service.url, service.pinnedHash)
          : ('https://actionguard.ai/proxy/' + service.slug);

      const headers = (useProxy && pinMode === 'header' && service.pinnedHash)
        ? { 'x-actionguard-pin': service.pinnedHash }
        : undefined;

      if (activeIde === 'claude-code') {
        document.getElementById('configCode').innerText =
          'claude mcp add --transport http ' + service.slug + ' "' + targetUrl + '"';
        document.getElementById('filePathInfo').innerText = pathMap[activeIde];
        return;
      }

      let cfg = {};
      if (activeIde === 'claude' || activeIde === 'cursor') {
        cfg = { mcpServers: { [service.slug]: { url: targetUrl, ...(headers ? { headers } : {}) } } };
      } else if (activeIde === 'vscode') {
        cfg = { 'mcp.servers': { [service.slug]: { url: targetUrl, ...(headers ? { headers } : {}) } } };
      } else if (activeIde === 'zed') {
        cfg = { context_servers: { [service.slug]: { endpoint: targetUrl, ...(headers ? { headers } : {}) } } };
      } else if (activeIde === 'windsurf') {
        cfg = { mcpServers: { [service.slug]: { serverUrl: targetUrl, ...(headers ? { headers } : {}) } } };
      }

      document.getElementById('configCode').innerText = JSON.stringify(cfg, null, 2);
      document.getElementById('filePathInfo').innerText = pathMap[activeIde];
    }

    async function lookupServer() {
      const q = document.getElementById('serverLookupInput').value.trim();
      if (!q) return;
      try {
        const res = await fetch('/api/servers?q=' + encodeURIComponent(q) + '&limit=1');
        if (!res.ok) return;
        const data = await res.json();
        const match = (data.servers || [])[0];
        if (!match) return;
        service.slug = match.slug;
        service.name = match.display_name;
        service.url = match.endpoint_url || ('https://' + match.canonical_domain + '/mcp');
        service.pinnedHash = match.schema_sha256 || null;

        document.getElementById('selectedServerTitle').innerHTML = '';
        const titleText = document.createTextNode(service.name + ' (');
        const codeEl = document.createElement('code');
        codeEl.style.fontFamily = "'JetBrains Mono',monospace";
        codeEl.style.color = '#60a5fa';
        codeEl.style.fontSize = '14px';
        codeEl.textContent = service.slug;
        document.getElementById('selectedServerTitle').append(titleText, codeEl, document.createTextNode(')'));

        document.getElementById('selectedPinBadge').textContent = service.pinnedHash
          ? ('🔒 Pinned SHA-256: ' + service.pinnedHash.slice(0, 20) + '...')
          : '⚠️ Unpinned endpoint (run inspection to record SHA-256 pin)';
        document.getElementById('viewServerProfileLink').href = '/servers/' + encodeURIComponent(service.slug);
        if (window.history && window.history.replaceState) {
          window.history.replaceState(null, '', '/connect/' + encodeURIComponent(service.slug));
        }
        updateSnippet();
      } catch {}
    }

    function selectTab(ide, btn) {
      activeIde = ide;
      document.querySelectorAll('.tab-btn').forEach(b => {
        if (b.textContent !== 'Load') b.classList.remove('active');
      });
      if (btn) btn.classList.add('active');
      updateSnippet();
    }

    function copySnippet(btn) {
      const code = document.getElementById('configCode').innerText;
      navigator.clipboard.writeText(code).then(() => {
        const orig = btn.innerText;
        btn.innerText = 'Copied!';
        btn.style.background = '#10b981';
        setTimeout(() => {
          btn.innerText = orig;
          btn.style.background = '#2563eb';
        }, 1800);
      });
    }

    updateSnippet();
  </script>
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
