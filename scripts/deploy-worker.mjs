#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  checkProductionProvenance,
  verifyExactShaCiChecks,
} from './guard-production-provenance.mjs';

const WRANGLER_CONFIG = 'apps/worker/wrangler.jsonc';
export const DEFAULT_PROBE_URL = 'https://actionguard.ai/status';
export const DEFAULT_REDIRECT_PROBE_URL = 'https://action-guard.com/status';

export function parseDeployArgs(args) {
  const usage =
    'Usage: node scripts/deploy-worker.mjs <--check|--deploy> --expected-sha <40-hex-sha>';
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      check: { type: 'boolean', default: false },
      deploy: { type: 'boolean', default: false },
      'expected-sha': { type: 'string' },
    },
  });
  if (positionals.length > 0 || values.check === values.deploy) {
    throw new Error(usage);
  }
  const expectedSha = String(values['expected-sha'] ?? '').trim();
  if (!/^[a-f0-9]{40}$/.test(expectedSha)) {
    throw new Error(`${usage} (invalid --expected-sha)`);
  }
  return {
    mode: values.deploy ? '--deploy' : '--check',
    expectedSha,
  };
}

export async function verifyLiveReadback({
  expectedVersion,
  probeUrl = DEFAULT_PROBE_URL,
  redirectProbeUrl = DEFAULT_REDIRECT_PROBE_URL,
  fetchFn = globalThis.fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  maxAttempts = 8,
  retryDelayMs = 3000,
} = {}) {
  let lastStatus = 0;
  let lastVersion = '';
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const sep = probeUrl.includes('?') ? '&' : '?';
    const bustUrl = `${probeUrl}${sep}ag-release=${Date.now()}-${attempt}`;
    const res = await fetchFn(bustUrl, {
      method: 'GET',
      redirect: 'manual',
      headers: { 'Cache-Control': 'no-cache' },
    });
    lastStatus = res.status;
    lastVersion = (res.headers.get('x-actionguard-worker-version') ?? '').trim();
    if (lastStatus === 200 && lastVersion === expectedVersion) {
      break;
    }
    if (attempt < maxAttempts) {
      await sleep(retryDelayMs);
    }
  }
  if (lastStatus !== 200) {
    throw new Error(`post-deploy probe ${probeUrl} returned HTTP ${lastStatus} (expected 200)`);
  }
  if (lastVersion !== expectedVersion) {
    throw new Error(
      `post-deploy x-actionguard-worker-version mismatch: got "${lastVersion || 'missing'}", expected "${expectedVersion}"`,
    );
  }

  const redirSep = redirectProbeUrl.includes('?') ? '&' : '?';
  const redirBust = `${redirectProbeUrl}${redirSep}ag-release=${Date.now()}`;
  const redirRes = await fetchFn(redirBust, {
    method: 'GET',
    redirect: 'manual',
    headers: { 'Cache-Control': 'no-cache' },
  });
  const location = (redirRes.headers.get('location') ?? '').trim();
  if (redirRes.status !== 301 || !location.startsWith(probeUrl)) {
    throw new Error(
      `companion redirect probe ${redirectProbeUrl} expected 301 -> ${probeUrl}*, got ${redirRes.status} -> ${location || 'missing'}`,
    );
  }
  return { status: lastStatus, version: lastVersion, redirectStatus: redirRes.status };
}

export async function resolveActiveDeployment({
  wranglerBin,
  cwd,
  env,
  expectedMessage,
  run = execFileSync,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  maxAttempts = 5,
}) {
  let latest = null;
  let latestMsg = '';
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const deploymentsRaw = String(
      run(wranglerBin, ['deployments', 'list', '-c', WRANGLER_CONFIG, '--json'], {
        cwd,
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    ).trim();
    const deployments = JSON.parse(deploymentsRaw);
    latest = Array.isArray(deployments) ? deployments[deployments.length - 1] : null;
    latestMsg = String(latest?.annotations?.['workers/message'] ?? '').trim();
    const hasVersion = Boolean(String(latest?.versions?.[0]?.version_id ?? '').trim());
    if (hasVersion && (!latestMsg || latestMsg === expectedMessage)) {
      break;
    }
    if (attempt < maxAttempts) {
      await sleep(2000);
    }
  }

  if (latestMsg && latestMsg !== expectedMessage) {
    throw new Error(
      `wrangler deployments list did not converge to "${expectedMessage}" (latest was "${latestMsg}")`,
    );
  }
  const activeVersion = String(latest?.versions?.[0]?.version_id ?? '').trim();
  if (!activeVersion) {
    throw new Error('unable to read deployed Worker version_id from wrangler deployments list');
  }
  return { deploymentId: latest.id, activeVersion };
}

export async function runDeploy(
  args,
  {
    check = checkProductionProvenance,
    ci = verifyExactShaCiChecks,
    run = execFileSync,
    fetchFn = globalThis.fetch,
    sleep,
    env = process.env,
    log = console.log,
  } = {},
) {
  const { mode, expectedSha } = parseDeployArgs(args);
  const provenance = check({ env });
  if (provenance.sha !== expectedSha) {
    throw new Error(
      `checked-out SHA (${provenance.sha}) does not match --expected-sha (${expectedSha})`,
    );
  }

  if (mode === '--check') {
    const receipt = { ...provenance, mode };
    log(JSON.stringify(receipt));
    return receipt;
  }

  const checks = ci(provenance.sha, { cwd: provenance.root, env });
  run('pnpm', ['build'], {
    cwd: provenance.root,
    env,
    stdio: 'inherit',
  });
  const afterBuildDirty = String(
    run('git', ['status', '--porcelain=v1', '--untracked-files=all'], {
      cwd: provenance.root,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }),
  ).trim();
  if (afterBuildDirty) {
    throw new Error('build dirtied tracked or untracked files; refusing production upload');
  }

  const wranglerBin = join(provenance.root, 'node_modules', '.bin', 'wrangler');
  const message = `master ${provenance.sha} PR #${provenance.pullRequest}`;
  run(wranglerBin, ['deploy', '-c', WRANGLER_CONFIG, '--message', message], {
    cwd: provenance.root,
    env,
    stdio: 'inherit',
  });

  const { deploymentId, activeVersion } = await resolveActiveDeployment({
    wranglerBin,
    cwd: provenance.root,
    env,
    expectedMessage: message,
    run,
    ...(sleep ? { sleep } : {}),
  });

  const probe = await verifyLiveReadback({
    expectedVersion: activeVersion,
    fetchFn,
    ...(sleep ? { sleep } : {}),
  });

  const receipt = {
    ...provenance,
    mode,
    deploymentId,
    versionId: activeVersion,
    checksVerified: checks.length,
    probe,
  };
  log(JSON.stringify(receipt));
  return receipt;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  runDeploy(process.argv.slice(2)).catch((error) => {
    console.error(`Production deploy refused: ${error.message}`);
    process.exit(1);
  });
}
