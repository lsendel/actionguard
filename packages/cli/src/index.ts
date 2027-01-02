#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {
  type ActionGuardManifest,
  type InspectionReport,
  type LintFinding,
  compileToA2AAgentCard,
  compileToDnsAidRecords,
  compileToMcpRegistry,
  computeDualHash,
  convertOpenApiToMcp,
  runInspection,
  validateManifest,
} from '@actionguard/core';
import { postOrUpdatePrComment } from './github-pr.js';

const args = process.argv.slice(2);
const command = args[0];

function printHelp(): void {
  console.log(`
\x1b[1m\x1b[34mActionGuard.ai CLI\x1b[0m — Verification & Schema Drift Detection for AI Agents

\x1b[1mUSAGE:\x1b[0m
  actionguard init [--name <name>]          Initialize ActionGuard manifests & GitHub Action in project
  actionguard convert <spec|url>            Convert OpenAPI/Swagger spec into verified MCP manifests
  actionguard inspect <url>                 Run 5-stage live protocol & security audit
  actionguard compile [manifest.json]       Compile actionguard.json to MCP, A2A & DNS-AID
  actionguard check <url> --pin <hash>      CI/CD gate: exit 1 if remote schema drifts
  actionguard search [query] [--tools]      Search verified MCP servers or indexed tool capabilities
  actionguard connect <slug|url>            Generate Zero-Trust hash-pinned MCP client config / CLI command
  actionguard mcp                           Run as Model Context Protocol (MCP) stdio server
  actionguard help                          Show this help message

\x1b[1mOPTIONS:\x1b[0m
  --pin <hash>             Expected schema_sha256 digest to enforce
  --format <text|json|sarif> Output format (json supported on search/check; sarif on check)
  --tools                  Search capability-indexed MCP tools instead of server summaries
  --grade <grade>          Filter search by grade (A+, A, B, C, D, verified, all)
  --limit <n>              Maximum search matches to return
  --client <ide>           Target client for connect: cursor, claude, claude-code, vscode, zed, windsurf
  --mode <url|header|direct> Proxy lock mode for connect (default: url)
  --header <name:value>    Custom HTTP header for authenticated endpoints
  --comment-pr             Post or update rich markdown review comment on GitHub PR
  --github-token <token>   GitHub API token for PR comments (default $GITHUB_TOKEN)

\x1b[1mEXAMPLES:\x1b[0m
  npx @actionguard/cli init
  npx @actionguard/cli inspect https://example.com/mcp
  npx @actionguard/cli search booking --tools --grade A
  npx @actionguard/cli connect actionguard.ai --client claude-code
  npx @actionguard/cli compile ./actionguard.json
  npx @actionguard/cli check https://actionguard.ai/mcp --pin 4f53cda18c2b...
  npx @actionguard/cli mcp
`);
}

async function handleInit(customName?: string): Promise<void> {
  const cwd = process.cwd();
  console.log('\n\x1b[36m⚡ Initializing ActionGuard for project...\x1b[0m\n');

  let projectName = customName;
  let description = 'Model Context Protocol (MCP) server';
  let repoUrl: string | undefined;

  // Infer from package.json if present
  const pkgPath = path.join(cwd, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (!projectName && pkg.name) {
        projectName = pkg.name.replace(/^@[^/]+\//, '');
      }
      if (pkg.description) description = pkg.description;
      if (pkg.repository) {
        repoUrl = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository.url;
      }
    } catch {
      // ignore
    }
  }

  // Infer from directory name if still missing
  if (!projectName) {
    projectName = path
      .basename(cwd)
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '-');
  }

  const title = projectName
    .split(/[-_]/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');

  const manifestPath = path.join(cwd, 'actionguard.json');
  if (!fs.existsSync(manifestPath)) {
    const starterManifest = {
      $schema: 'https://actionguard.ai/schemas/v1/manifest.schema.json',
      name: projectName,
      title: `${title} MCP Server`,
      description,
      version: '1.0.0',
      domain: `${projectName}.internal`,
      ...(repoUrl ? { repository: { url: repoUrl, source: 'github' } } : {}),
      endpoints: [
        {
          protocol: 'mcp',
          transport: 'streamable-http',
          url: 'http://localhost:3000/mcp',
        },
      ],
      capabilities: {
        tools: [],
      },
    };

    fs.writeFileSync(manifestPath, JSON.stringify(starterManifest, null, 2));
    console.log('  \x1b[32m✔\x1b[0m Generated \x1b[1mactionguard.json\x1b[0m');
  } else {
    console.log('  \x1b[33mℹ\x1b[0m Found existing \x1b[1mactionguard.json\x1b[0m');
  }

  // Compile manifests
  await handleCompile('actionguard.json');

  // Create GitHub Action workflow gate
  const workflowDir = path.join(cwd, '.github', 'workflows');
  fs.mkdirSync(workflowDir, { recursive: true });
  const workflowPath = path.join(workflowDir, 'verify-mcp.yml');

  if (!fs.existsSync(workflowPath)) {
    const workflowYaml = `name: ActionGuard MCP Schema Gate

on:
  pull_request:
    branches: [main, master]
  workflow_dispatch:

jobs:
  verify-mcp:
    name: Verify Upstream MCP Tools
    runs-on: ubuntu-latest
    steps:
      - name: Verify Upstream MCP Tools with ActionGuard
        uses: lsendel/actionguard@v1
        with:
          target_url: 'https://example.com/mcp'
          # pinned_hash: 'expected-schema-sha256'
`;
    fs.writeFileSync(workflowPath, workflowYaml);
    console.log(
      '  \x1b[32m✔\x1b[0m Generated \x1b[1m.github/workflows/verify-mcp.yml\x1b[0m (CI Gate)',
    );
  } else {
    console.log('  \x1b[33mℹ\x1b[0m Found existing \x1b[1m.github/workflows/verify-mcp.yml\x1b[0m');
  }

  console.log('\n\x1b[32m🎉 ActionGuard onboarding complete!\x1b[0m');
  console.log('Next steps:');
  console.log('  1. Inspect your live server:  \x1b[36mactionguard inspect <url>\x1b[0m');
  console.log(
    '  2. Lock your schema in CI:    \x1b[36mactionguard check <url> --pin <hash>\x1b[0m',
  );
  console.log('  3. Claim your domain badge:   \x1b[36mhttps://actionguard.ai/verify\x1b[0m\n');
}

async function handleConvert(specPathOrUrl?: string, outDir = '.'): Promise<void> {
  if (!specPathOrUrl) {
    console.error(
      '\x1b[31mError: Missing OpenAPI file path or URL.\x1b[0m Usage: actionguard convert <openapi.json|url>',
    );
    process.exit(1);
    return;
  }

  console.log(`\n\x1b[36m⚡ Converting OpenAPI specification:\x1b[0m ${specPathOrUrl} ...\n`);

  let specContent = '';
  try {
    if (specPathOrUrl.startsWith('http://') || specPathOrUrl.startsWith('https://')) {
      const res = await fetch(specPathOrUrl);
      if (!res.ok) throw new Error(`HTTP fetch failed with status ${res.status}`);
      specContent = await res.text();
    } else {
      specContent = fs.readFileSync(path.resolve(specPathOrUrl), 'utf8');
    }

    const conversion = convertOpenApiToMcp(specContent);
    const hashes = await computeDualHash(conversion.tools);

    const targetManifest: ActionGuardManifest = {
      $schema: 'https://actionguard.ai/schema/v1/actionguard.json',
      name: conversion.projectName,
      title: conversion.title,
      description: conversion.description,
      version: '1.0.0',
      domain: `${conversion.projectName}.example.com`,
      endpoints: [
        {
          protocol: 'mcp',
          transport: 'streamable-http',
          url: `https://${conversion.projectName}.example.com/mcp`,
        },
      ],
      capabilities: {
        tools: conversion.tools.map((t) => ({
          id: t.name,
          name: t.name,
          description: t.description || '',
          annotations: t.annotations,
          inputSchema: t.inputSchema as Record<string, unknown>,
        })),
      },
    };

    const outPath = path.resolve(outDir);
    fs.mkdirSync(outPath, { recursive: true });

    // Write actionguard.json
    fs.writeFileSync(
      path.join(outPath, 'actionguard.json'),
      `${JSON.stringify(targetManifest, null, 2)}\n`,
    );
    console.log('  \x1b[32m✔\x1b[0m Generated \x1b[1mactionguard.json\x1b[0m');

    // Write server.json
    const mcpRegistry = compileToMcpRegistry(targetManifest);
    fs.writeFileSync(
      path.join(outPath, 'server.json'),
      `${JSON.stringify(mcpRegistry, null, 2)}\n`,
    );
    console.log(
      '  \x1b[32m✔\x1b[0m Generated \x1b[1mserver.json\x1b[0m (MCP Model Context Protocol Registry)',
    );

    // Write .well-known/agent-card.json
    const wellKnownDir = path.join(outPath, '.well-known');
    fs.mkdirSync(wellKnownDir, { recursive: true });
    const agentCard = compileToA2AAgentCard(targetManifest);
    fs.writeFileSync(
      path.join(wellKnownDir, 'agent-card.json'),
      `${JSON.stringify(agentCard, null, 2)}\n`,
    );
    console.log(
      '  \x1b[32m✔\x1b[0m Generated \x1b[1m.well-known/agent-card.json\x1b[0m (A2A Protocol)',
    );

    console.log(
      `\n\x1b[32m🎉 Successfully converted ${conversion.tools.length} OpenAPI operations into MCP tools!\x1b[0m`,
    );
    console.log('\x1b[1mCryptographic Dual-Hash Baseline:\x1b[0m');
    console.log(`  Schema SHA-256:       \x1b[34m${hashes.schema_sha256}\x1b[0m`);
    console.log(`  Descriptions SHA-256: \x1b[35m${hashes.descriptions_sha256}\x1b[0m`);
    console.log('\nNext steps:');
    console.log(
      `  Lock this schema in CI: \x1b[36mactionguard check <url> --pin ${hashes.schema_sha256}\x1b[0m\n`,
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`\x1b[31mConversion failed:\x1b[0m ${msg}`);
    process.exit(1);
  }
}

function writeGithubOutputs(report: InspectionReport): void {
  if (process.env.GITHUB_OUTPUT) {
    try {
      fs.appendFileSync(
        process.env.GITHUB_OUTPUT,
        `schema_hash=${report.hashes.schema_sha256}\ndescriptions_hash=${report.hashes.descriptions_sha256}\ngrade=${report.score.grade}\nscore=${report.score.numericalScore}\n`,
      );
    } catch {
      // Ignore output append error
    }
  }
}

async function handleInspect(
  targetUrl?: string,
  options: { commentPr?: boolean; githubToken?: string } = {},
): Promise<void> {
  if (!targetUrl) {
    console.error('\x1b[31mError: Missing target URL.\x1b[0m Usage: actionguard inspect <url>');
    process.exit(1);
    return;
  }

  console.log(`\n\x1b[36m⚡ Probing target:\x1b[0m ${targetUrl} ...\n`);

  try {
    const report = await runInspection(targetUrl);

    if (options.commentPr || process.env.GITHUB_ACTIONS === 'true') {
      await postOrUpdatePrComment(report, {
        token: options.githubToken,
      });
    }

    let gradeColor = '\x1b[32m'; // Green
    if (report.score.grade === 'B') gradeColor = '\x1b[34m';
    else if (report.score.grade === 'C') gradeColor = '\x1b[33m';
    else if (report.score.grade === 'D' || report.score.grade === 'F') gradeColor = '\x1b[31m';

    console.log(
      '\x1b[1m══════════════════════════════════════════════════════════════════════════\x1b[0m',
    );
    console.log(`  \x1b[1mTarget:\x1b[0m   ${report.targetDomain} (${report.targetUrl})`);
    console.log(
      `  \x1b[1mGrade:\x1b[0m    ${gradeColor}\x1b[1m${report.score.grade} (${report.score.numericalScore}/100)\x1b[0m`,
    );
    console.log(
      `  \x1b[1mTools:\x1b[0m    ${report.tools.length} discovered (~${report.tokenCostEstimate} tokens/turn)`,
    );
    console.log(
      '\x1b[1m══════════════════════════════════════════════════════════════════════════\x1b[0m\n',
    );

    console.log('\x1b[1mCRYPTOGRAPHIC DUAL-HASH:\x1b[0m');
    console.log(`  \x1b[34mSchema SHA-256:\x1b[0m       ${report.hashes.schema_sha256}`);
    console.log(`  \x1b[35mDescriptions SHA-256:\x1b[0m ${report.hashes.descriptions_sha256}\n`);

    console.log('\x1b[1mINSPECTION FINDINGS:\x1b[0m');
    for (const f of report.findings) {
      const tag =
        f.status === 'pass'
          ? '\x1b[32m[PASS]\x1b[0m'
          : f.status === 'warn'
            ? '\x1b[33m[WARN]\x1b[0m'
            : '\x1b[31m[FAIL]\x1b[0m';
      console.log(`  ${tag} \x1b[1m${f.title}\x1b[0m: ${f.message}`);
    }

    writeGithubOutputs(report);

    console.log(
      `\n\x1b[32m✔ Inspection complete.\x1b[0m View live dashboard at: https://actionguard.ai/reports/${report.id}\n`,
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`\x1b[31mInspection failed:\x1b[0m ${msg}`);
    process.exit(1);
  }
}

async function handleCompile(manifestPath = 'actionguard.json'): Promise<void> {
  const resolvedPath = path.resolve(process.cwd(), manifestPath);
  if (!fs.existsSync(resolvedPath)) {
    console.error(`\x1b[31mError:\x1b[0m Manifest file not found at ${resolvedPath}`);
    process.exit(1);
  }

  try {
    const raw = JSON.parse(fs.readFileSync(resolvedPath, 'utf8'));
    const manifest = validateManifest(raw);

    console.log(
      `\n\x1b[36mCompiling manifests for ${manifest.title} v${manifest.version}...\x1b[0m\n`,
    );

    const mcpJson = compileToMcpRegistry(manifest);
    const a2aCard = compileToA2AAgentCard(manifest);
    const dnsRecords = compileToDnsAidRecords(manifest);

    // Write out compiled files
    const outDir = process.cwd();
    fs.mkdirSync(path.join(outDir, '.well-known'), { recursive: true });

    fs.writeFileSync(path.join(outDir, 'server.json'), mcpJson);
    fs.writeFileSync(path.join(outDir, '.well-known', 'agent-card.json'), a2aCard);
    fs.writeFileSync(path.join(outDir, 'dns-aid.zone'), dnsRecords);

    console.log('  \x1b[32m✔\x1b[0m Generated \x1b[1mserver.json\x1b[0m (Official MCP Registry)');
    console.log(
      '  \x1b[32m✔\x1b[0m Generated \x1b[1m.well-known/agent-card.json\x1b[0m (A2A Protocol v1.0)',
    );
    console.log('  \x1b[32m✔\x1b[0m Generated \x1b[1mdns-aid.zone\x1b[0m (RFC 8552 / RFC 9460)');
    console.log('\n\x1b[32mAll manifests compiled successfully.\x1b[0m\n');
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`\x1b[31mCompilation failed:\x1b[0m ${msg}`);
    process.exit(1);
  }
}

function generateSarifReport(report: InspectionReport, pinnedHash?: string) {
  const rules = report.findings.map((f: LintFinding) => ({
    id: f.id,
    name: f.title,
    shortDescription: { text: f.message },
    defaultConfiguration: {
      level: f.status === 'fail' ? 'error' : f.status === 'warn' ? 'warning' : 'note',
    },
  }));

  const results = report.findings
    .filter((f: LintFinding) => f.status === 'fail' || f.status === 'warn')
    .map((f: LintFinding) => ({
      ruleId: f.id,
      level: f.status === 'fail' ? 'error' : 'warning',
      message: { text: f.message },
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: report.targetUrl },
          },
        },
      ],
    }));

  if (pinnedHash && report.hashes.schema_sha256 !== pinnedHash) {
    results.unshift({
      ruleId: 'AG-DRIFT-001',
      level: 'error',
      message: {
        text: `Breaking schema drift detected: Expected ${pinnedHash}, observed ${report.hashes.schema_sha256}`,
      },
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: report.targetUrl },
          },
        },
      ],
    });
  }

  return {
    $schema:
      'https://raw.githubusercontent.com/oasis-tcs/sarif-spec/master/Schemata/sarif-schema-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'ActionGuard',
            version: '1.0.0',
            informationUri: 'https://actionguard.ai',
            rules,
          },
        },
        results,
      },
    ],
  };
}

async function handleCheck(
  targetUrl?: string,
  pinnedHash?: string,
  format: 'text' | 'json' | 'sarif' = 'text',
  options: { commentPr?: boolean; githubToken?: string } = {},
): Promise<void> {
  if (!targetUrl || !pinnedHash) {
    console.error('\x1b[31mError: Target URL and --pin <hash> are required.\x1b[0m');
    process.exit(1);
    return;
  }

  if (format === 'text') {
    console.log(
      `\n\x1b[36mCI Gate: Checking ${targetUrl} against pinned hash:\x1b[0m ${pinnedHash} ...\n`,
    );
  }

  try {
    const report = await runInspection(targetUrl);
    const hasDrift = report.hashes.schema_sha256 !== pinnedHash;
    const hasSecurityFailures = report.score.failCount > 0;
    const isGithub = process.env.GITHUB_ACTIONS === 'true';

    // Post or update PR comment if in GitHub Actions or requested via flag
    if (options.commentPr || isGithub) {
      await postOrUpdatePrComment(report, {
        token: options.githubToken,
        pinnedHash,
      });
    }

    writeGithubOutputs(report);

    if (format === 'json') {
      console.log(JSON.stringify(report, null, 2));
    } else if (format === 'sarif') {
      console.log(JSON.stringify(generateSarifReport(report, pinnedHash), null, 2));
    }

    if (hasDrift) {
      if (isGithub) {
        console.log(
          `::error title=ActionGuard Schema Drift::Upstream schema hash mismatch! Expected ${pinnedHash}, observed ${report.hashes.schema_sha256}`,
        );
      }
      if (format === 'text') {
        console.error('\x1b[31m[FAILED CI GATE]\x1b[0m Schema hash mismatch!');
        console.error(`  Expected: ${pinnedHash}`);
        console.error(`  Observed: ${report.hashes.schema_sha256}`);
        console.error('\nThe upstream endpoint has drifted or broken its schema contract.');
      }
      process.exit(1);
    }

    if (hasSecurityFailures) {
      if (isGithub) {
        console.log(
          `::error title=ActionGuard Protocol Failure::Security or protocol checks failed on ${targetUrl}.`,
        );
      }
      if (format === 'text') {
        console.error('\x1b[31m[FAILED CI GATE]\x1b[0m Security or protocol checks failed.');
      }
      process.exit(1);
    }

    if (isGithub) {
      console.log(
        `::notice title=ActionGuard Passed::Schema matches pinned hash (${pinnedHash.substring(0, 12)}...) with 0 security failures.`,
      );
    }

    if (format === 'text') {
      console.log(
        '\x1b[32m✔ [PASSED CI GATE]\x1b[0m Schema matches pinned hash. 0 security failures.\n',
      );
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (process.env.GITHUB_ACTIONS === 'true') {
      console.log(`::error title=ActionGuard Error::${msg}`);
    }
    console.error(`\x1b[31mCheck failed:\x1b[0m ${msg}`);
    process.exit(1);
  }
}

type CliClientType = 'cursor' | 'claude' | 'claude-code' | 'vscode' | 'zed' | 'windsurf';
type CliConnectMode = 'url' | 'header' | 'direct';

function getApiBase(): string {
  return (process.env.ACTIONGUARD_API_BASE || 'https://actionguard.ai').replace(/\/+$/, '');
}

function buildCliZeroTrustProxyUrl(
  targetUrl: string,
  pinnedHash?: string | null,
  apiBase = 'https://actionguard.ai',
): string {
  const sp = new URLSearchParams({ target: targetUrl });
  if (pinnedHash?.trim()) {
    sp.set('pin', pinnedHash.trim());
  }
  return `${apiBase.replace(/\/+$/, '')}/v1/proxy?${sp.toString()}`;
}

function formatCliClientConfig(
  client: CliClientType,
  service: { slug: string; url: string; pinnedHash?: string | null },
  mode: CliConnectMode = 'url',
  apiBase = 'https://actionguard.ai',
): string {
  const cleanBase = apiBase.replace(/\/+$/, '');
  const targetUrl =
    mode === 'direct'
      ? service.url
      : mode === 'header'
        ? `${cleanBase}/proxy/${service.slug}`
        : buildCliZeroTrustProxyUrl(service.url, service.pinnedHash, cleanBase);

  const headers: Record<string, string> = {};
  if (mode === 'header' && service.pinnedHash?.trim()) {
    headers['x-actionguard-pin'] = service.pinnedHash.trim();
  }

  if (client === 'claude-code') {
    const cliUrl =
      mode === 'direct'
        ? service.url
        : buildCliZeroTrustProxyUrl(service.url, service.pinnedHash, cleanBase);
    return `claude mcp add --transport http ${service.slug} "${cliUrl}"`;
  }

  if (client === 'vscode') {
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
  }

  if (client === 'zed') {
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
  }

  if (client === 'windsurf') {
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
  }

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
}

async function handleSearch(opts: {
  query: string;
  tools: boolean;
  grade?: string;
  limit?: number;
  format: 'text' | 'json';
}): Promise<void> {
  const apiBase = getApiBase();
  const endpoint = new URL(opts.tools ? `${apiBase}/api/tools` : `${apiBase}/v1/routing/resolve`);
  if (opts.query.trim()) {
    endpoint.searchParams.set('q', opts.query.trim());
  }
  if (opts.grade?.trim()) {
    endpoint.searchParams.set('grade', opts.grade.trim());
  }
  if (typeof opts.limit === 'number' && Number.isFinite(opts.limit) && opts.limit > 0) {
    endpoint.searchParams.set('limit', String(Math.trunc(opts.limit)));
  }

  const res = await fetch(endpoint.toString());
  if (!res.ok) {
    console.error(`\x1b[31mSearch failed:\x1b[0m HTTP ${res.status} from ${endpoint.toString()}`);
    process.exit(1);
  }

  const data = (await res.json()) as Record<string, unknown>;
  if (opts.format === 'json') {
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  if (opts.tools) {
    const tools = (data.tools as Array<Record<string, unknown>>) || [];
    const filteredCount = Number(data.filteredCount ?? tools.length);
    const totalTools = Number(data.totalTools ?? filteredCount);
    console.log(
      `\n\x1b[1m\x1b[36mActionGuard Verified MCP Tools\x1b[0m (${filteredCount} match${filteredCount === 1 ? '' : 'es'} of ${totalTools} indexed)\n`,
    );
    if (tools.length === 0) {
      console.log('  No matching verified MCP tools found.\n');
      return;
    }
    for (const t of tools) {
      const server = (t.server as Record<string, unknown>) || {};
      const params = Array.isArray(t.param_names) ? (t.param_names as string[]) : [];
      const pin = typeof server.schema_sha256 === 'string' ? server.schema_sha256 : '';
      console.log(
        `  \x1b[1m${String(t.tool_name)}\x1b[0m  \x1b[32m[${String(server.overall_grade ?? 'A')}]\x1b[0m  ${String(server.display_name ?? server.slug ?? '')}`,
      );
      if (t.description) {
        console.log(`    ${String(t.description).slice(0, 140)}`);
      }
      if (params.length > 0) {
        console.log(`    params: ${params.join(', ')}`);
      }
      console.log(
        `    endpoint: ${String(server.endpoint_url ?? '')}${pin ? ` | pin: ${pin.slice(0, 16)}...` : ''}`,
      );
      if (server.slug) {
        console.log(`    connect:  npx @actionguard/cli connect ${String(server.slug)}`);
      }
      console.log('');
    }
    return;
  }

  const matches = (data.matches as Array<Record<string, unknown>>) || [];
  console.log(
    `\n\x1b[1m\x1b[36mActionGuard Verified MCP Servers\x1b[0m (${matches.length} result${matches.length === 1 ? '' : 's'})\n`,
  );
  if (matches.length === 0) {
    console.log('  No matching verified MCP servers found.\n');
    return;
  }
  for (const m of matches) {
    const pin = typeof m.current_schema_sha256 === 'string' ? m.current_schema_sha256 : '';
    const latency = typeof m.last_latency_ms === 'number' ? ` • ${m.last_latency_ms}ms` : '';
    const toolCount =
      typeof m.tool_count === 'number' && m.tool_count > 0 ? ` • ${m.tool_count} tools` : '';
    const matchedTools = Array.isArray(m.matched_tools) ? (m.matched_tools as string[]) : [];
    console.log(
      `  \x1b[1m${String(m.display_name ?? m.slug)}\x1b[0m  \x1b[32m[${String(m.overall_grade ?? 'A')}]\x1b[0m${latency}${toolCount}`,
    );
    console.log(`    url:     ${String(m.url ?? '')}`);
    if (pin) {
      console.log(`    pin:     ${pin}`);
    }
    if (matchedTools.length > 0) {
      console.log(`    matched: ${matchedTools.join(', ')}`);
    }
    if (m.slug) {
      console.log(`    connect: npx @actionguard/cli connect ${String(m.slug)}`);
    }
    console.log('');
  }
}

async function handleConnect(
  target: string | undefined,
  opts: {
    client: CliClientType;
    mode: CliConnectMode;
    pin?: string;
  },
): Promise<void> {
  if (!target || target.startsWith('--')) {
    console.error(
      '\x1b[31mError:\x1b[0m Missing server slug or URL. Usage: actionguard connect <slug|url> [--client cursor|claude|claude-code|vscode|zed|windsurf]',
    );
    process.exit(1);
  }

  const apiBase = getApiBase();
  const publicProxyBase = process.env.ACTIONGUARD_PROXY_BASE || 'https://actionguard.ai';
  let slug = target;
  let upstreamUrl = target;
  let pinnedHash: string | null = opts.pin?.trim() || null;

  if (/^https?:\/\//i.test(target)) {
    const parsed = new URL(target);
    slug = parsed.hostname.toLowerCase().replace(/[^a-z0-9._-]/g, '-');
    if (!pinnedHash && opts.mode !== 'direct') {
      const report = await runInspection(target);
      pinnedHash = report.hashes.schema_sha256 || null;
    }
  } else {
    const res = await fetch(`${apiBase}/api/servers/${encodeURIComponent(target)}`);
    if (!res.ok) {
      console.error(
        `\x1b[31mConnect lookup failed:\x1b[0m Server "${target}" returned HTTP ${res.status}`,
      );
      process.exit(1);
    }
    const payload = (await res.json()) as {
      service?: { slug?: string };
      endpoints?: Array<{ url?: string; current_schema_sha256?: string | null }>;
    };
    const ep = payload.endpoints?.[0];
    if (!ep?.url) {
      console.error(
        `\x1b[31mConnect lookup failed:\x1b[0m No active MCP endpoint found for "${target}"`,
      );
      process.exit(1);
    }
    slug = payload.service?.slug || target;
    upstreamUrl = ep.url;
    if (!pinnedHash) {
      pinnedHash = ep.current_schema_sha256 || null;
    }
  }

  console.log(
    formatCliClientConfig(
      opts.client,
      { slug, url: upstreamUrl, pinnedHash },
      opts.mode,
      publicProxyBase,
    ),
  );
}

async function handleMcpStdio(): Promise<void> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: false,
  });

  const sendResponse = (msg: unknown) => {
    process.stdout.write(`${JSON.stringify(msg)}\n`);
  };

  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const req = JSON.parse(trimmed);
      const id = req.id;
      const method = req.method;

      if (method === 'initialize') {
        sendResponse({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: {
              tools: {},
            },
            serverInfo: {
              name: 'actionguard-inspector',
              version: '1.0.12',
            },
          },
        });
      } else if (method === 'notifications/initialized') {
        // Initialized notification, no response required
      } else if (method === 'ping') {
        sendResponse({ jsonrpc: '2.0', id, result: {} });
      } else if (method === 'tools/list') {
        sendResponse({
          jsonrpc: '2.0',
          id,
          result: {
            tools: [
              {
                name: 'actionguard_inspect',
                description:
                  'Run a 5-stage continuous reliability, security, and schema audit of an MCP server or AI agent endpoint.',
                inputSchema: {
                  type: 'object',
                  properties: {
                    url: {
                      type: 'string',
                      description: 'The target MCP server or agent endpoint URL to audit',
                    },
                  },
                  required: ['url'],
                },
                annotations: {
                  readOnlyHint: true,
                },
              },
              {
                name: 'actionguard_check_drift',
                description:
                  "Verify whether an MCP server's tools schema or descriptions have drifted from a pinned Dual-Hash.",
                inputSchema: {
                  type: 'object',
                  properties: {
                    url: {
                      type: 'string',
                      description: 'The target MCP server endpoint URL',
                    },
                    pinnedSchemaHash: {
                      type: 'string',
                      description: 'Pinned 64-char hex SHA-256 schema hash',
                    },
                  },
                  required: ['url', 'pinnedSchemaHash'],
                },
                annotations: {
                  readOnlyHint: true,
                },
              },
              {
                name: 'actionguard_search_servers',
                description:
                  'Search ActionGuard verified MCP servers by keyword or reliability grade and retrieve their live endpoint URLs and pinned SHA-256 hashes.',
                inputSchema: {
                  type: 'object',
                  properties: {
                    query: {
                      type: 'string',
                      description: 'Optional keyword matching server name, domain, or slug',
                    },
                    grade: {
                      type: 'string',
                      description:
                        'Optional filter: "A+", "A", "B", "C", "D", "verified" (Domain Verified), or "all"',
                    },
                    limit: {
                      type: 'number',
                      description: 'Maximum results to return (1 to 50, default 10)',
                    },
                  },
                },
                annotations: {
                  readOnlyHint: true,
                },
              },
              {
                name: 'actionguard_search_tools',
                description:
                  'Search verified MCP tools by capability, tool name, description, or parameter name across monitored public servers and retrieve their live endpoints and pinned SHA-256 schema hashes.',
                inputSchema: {
                  type: 'object',
                  properties: {
                    query: {
                      type: 'string',
                      description:
                        'Capability keyword matching tool name, description, parameter, or server',
                    },
                    grade: {
                      type: 'string',
                      description:
                        'Optional filter: "A+", "A", "B", "C", "D", "verified" (Domain Verified), or "all"',
                    },
                    limit: {
                      type: 'number',
                      description: 'Maximum tool matches to return (1 to 100, default 15)',
                    },
                  },
                },
                annotations: {
                  readOnlyHint: true,
                },
              },
            ],
          },
        });
      } else if (method === 'tools/call') {
        const toolName = req.params?.name;
        const toolArgs = req.params?.arguments || {};

        if (toolName === 'actionguard_inspect') {
          const report = await runInspection(toolArgs.url);
          sendResponse({
            jsonrpc: '2.0',
            id,
            result: {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify(report, null, 2),
                },
              ],
            },
          });
        } else if (toolName === 'actionguard_check_drift') {
          const report = await runInspection(toolArgs.url);
          const matches = report.hashes.schema_sha256 === toolArgs.pinnedSchemaHash;
          sendResponse({
            jsonrpc: '2.0',
            id,
            result: {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify(
                    {
                      matches,
                      targetUrl: toolArgs.url,
                      expectedHash: toolArgs.pinnedSchemaHash,
                      observedHash: report.hashes.schema_sha256,
                      drifted: !matches,
                      grade: report.score.grade,
                    },
                    null,
                    2,
                  ),
                },
              ],
            },
          });
        } else if (toolName === 'actionguard_search_servers') {
          const resolveUrl = new URL('https://actionguard.ai/v1/routing/resolve');
          if (typeof toolArgs.query === 'string' && toolArgs.query.trim()) {
            resolveUrl.searchParams.set('q', toolArgs.query.trim());
          }
          if (typeof toolArgs.grade === 'string' && toolArgs.grade.trim()) {
            resolveUrl.searchParams.set('grade', toolArgs.grade.trim());
          }
          if (typeof toolArgs.limit === 'number') {
            resolveUrl.searchParams.set('limit', String(toolArgs.limit));
          }
          const res = await fetch(resolveUrl.toString());
          if (!res.ok) {
            throw new Error(`Catalog search failed with HTTP ${res.status}`);
          }
          const data = await res.json();
          sendResponse({
            jsonrpc: '2.0',
            id,
            result: {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify(data, null, 2),
                },
              ],
            },
          });
        } else if (toolName === 'actionguard_search_tools') {
          const toolsUrl = new URL('https://actionguard.ai/api/tools');
          if (typeof toolArgs.query === 'string' && toolArgs.query.trim()) {
            toolsUrl.searchParams.set('q', toolArgs.query.trim());
          }
          if (typeof toolArgs.grade === 'string' && toolArgs.grade.trim()) {
            toolsUrl.searchParams.set('grade', toolArgs.grade.trim());
          }
          if (typeof toolArgs.limit === 'number') {
            toolsUrl.searchParams.set('limit', String(toolArgs.limit));
          }
          const res = await fetch(toolsUrl.toString());
          if (!res.ok) {
            throw new Error(`Tool search failed with HTTP ${res.status}`);
          }
          const data = await res.json();
          sendResponse({
            jsonrpc: '2.0',
            id,
            result: {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify(data, null, 2),
                },
              ],
            },
          });
        } else {
          sendResponse({
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Tool not found: ${toolName}` },
          });
        }
      } else if (id !== undefined) {
        sendResponse({
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Method not found: ${method}` },
        });
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      sendResponse({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: `Parse error: ${msg}` },
      });
    }
  });
}

async function main(): Promise<void> {
  if (!command && !process.stdin.isTTY) {
    await handleMcpStdio();
    return;
  }

  if (!command || command === 'help' || command === '--help' || command === '-h') {
    printHelp();
    return;
  }

  const commentPr = args.includes('--comment-pr');
  const tokenIdx = args.indexOf('--github-token');
  const githubToken = tokenIdx !== -1 ? args[tokenIdx + 1] : process.env.GITHUB_TOKEN;

  if (command === 'init') {
    const nameIdx = args.indexOf('--name');
    const customName = nameIdx !== -1 ? args[nameIdx + 1] : undefined;
    await handleInit(customName);
  } else if (command === 'convert') {
    const outIdx = args.indexOf('--out');
    const outDir = outIdx !== -1 ? args[outIdx + 1] : '.';
    await handleConvert(args[1], outDir);
  } else if (command === 'inspect') {
    await handleInspect(args[1], { commentPr, githubToken });
  } else if (command === 'compile') {
    await handleCompile(args[1]);
  } else if (command === 'check') {
    const pinIdx = args.indexOf('--pin');
    const pinHash = pinIdx !== -1 ? args[pinIdx + 1] : undefined;
    const formatIdx = args.indexOf('--format');
    const format = formatIdx !== -1 ? (args[formatIdx + 1] as 'text' | 'json' | 'sarif') : 'text';
    await handleCheck(args[1], pinHash, format, { commentPr, githubToken });
  } else if (command === 'search') {
    const flagWithValue = new Set(['--grade', '--limit', '--format', '--github-token']);
    const queryTokens: string[] = [];
    for (let i = 1; i < args.length; i++) {
      const tok = args[i];
      if (flagWithValue.has(tok)) {
        i++;
      } else if (!tok.startsWith('--')) {
        queryTokens.push(tok);
      }
    }
    const gradeIdx = args.indexOf('--grade');
    const limitIdx = args.indexOf('--limit');
    const formatIdx = args.indexOf('--format');
    await handleSearch({
      query: queryTokens.join(' '),
      tools: args.includes('--tools'),
      grade: gradeIdx !== -1 ? args[gradeIdx + 1] : undefined,
      limit: limitIdx !== -1 ? Number.parseInt(args[limitIdx + 1] ?? '', 10) : undefined,
      format: formatIdx !== -1 && args[formatIdx + 1] === 'json' ? 'json' : 'text',
    });
  } else if (command === 'connect') {
    const clientIdx = args.indexOf('--client');
    const rawClient = (clientIdx !== -1 ? args[clientIdx + 1] : 'cursor') as CliClientType;
    const validClients = new Set<CliClientType>([
      'cursor',
      'claude',
      'claude-code',
      'vscode',
      'zed',
      'windsurf',
    ]);
    const client: CliClientType = validClients.has(rawClient) ? rawClient : 'cursor';
    const modeIdx = args.indexOf('--mode');
    const rawMode = (modeIdx !== -1 ? args[modeIdx + 1] : 'url') as CliConnectMode;
    const validModes = new Set<CliConnectMode>(['url', 'header', 'direct']);
    const mode: CliConnectMode = validModes.has(rawMode) ? rawMode : 'url';
    const pinIdx = args.indexOf('--pin');
    const pin = pinIdx !== -1 ? args[pinIdx + 1] : undefined;
    await handleConnect(args[1], { client, mode, pin });
  } else if (command === 'mcp' || command === 'server') {
    await handleMcpStdio();
  } else {
    console.error(`Unknown command: "${command}"`);
    printHelp();
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
