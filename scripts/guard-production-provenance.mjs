#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const REPOSITORY = 'lsendel/actionguard';
export const DEFAULT_BRANCH = 'master';
export const REQUIRED_CI_CHECKS = ['Lint, Test & Protocol Audit'];
const DEPLOY_WORKFLOW_CHECK_NAMES = new Set(['deploy', 'validate']);
const GREEN_CONCLUSIONS = new Set(['success', 'neutral', 'skipped']);

export function normalizeOrigin(value) {
  const cleaned = String(value ?? '').replace(/^git@github\.com:/i, 'ssh://git@github.com/');
  try {
    const url = new URL(cleaned);
    if (!['https:', 'ssh:'].includes(url.protocol)) return '';
    return `${url.hostname}${url.pathname}`
      .replace(/\/+$/, '')
      .replace(/\.git$/i, '')
      .toLowerCase();
  } catch {
    return '';
  }
}

function extractActionsRunId(url) {
  const match = String(url ?? '').match(/\/actions\/runs\/(\d+)(?:\/|$)/);
  return match ? Number(match[1]) : null;
}

function hasActionsSuiteMetadata(run) {
  return (
    Number.isSafeInteger(run?.check_suite?.id) ||
    extractActionsRunId(run?.html_url) !== null ||
    extractActionsRunId(run?.details_url) !== null
  );
}

function isDeployCandidateCheckRun(run) {
  if (DEPLOY_WORKFLOW_CHECK_NAMES.has(run?.name)) return true;
  const envName = String(
    run?.deployment?.original_environment ?? run?.deployment?.environment ?? '',
  );
  return envName === 'production';
}

export function checkProductionProvenance({
  execFile = execFileSync,
  cwd = process.cwd(),
  env = process.env,
} = {}) {
  if (env.GIT_DIR || env.GIT_WORK_TREE || env.GIT_INDEX_FILE) {
    throw new Error('Git environment overrides are refused');
  }
  let root = cwd;
  const run = (cmd, args) =>
    String(
      execFile(cmd, args, {
        cwd: root,
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    ).trim();
  const git = (...args) => run('git', ['-c', 'core.fsmonitor=false', ...args]);
  root = git('rev-parse', '--show-toplevel');
  if (!root) throw new Error('missing repository root');
  if (/(?:^|[\\/])(?:\.gemini|antigravity|scratch)(?:[\\/]|$)/i.test(root)) {
    throw new Error('ephemeral or agent-scratch checkout paths are refused');
  }
  const gitStat = lstatSync(join(root, '.git'), { throwIfNoEntry: false });
  if (gitStat && !gitStat.isDirectory()) {
    throw new Error('linked git worktrees are refused for production deploy');
  }
  if (normalizeOrigin(git('remote', 'get-url', 'origin')) !== `github.com/${REPOSITORY}`) {
    throw new Error('origin is not the expected GitHub repository');
  }
  if (git('status', '--porcelain=v1', '--untracked-files=all', '--ignore-submodules=none')) {
    throw new Error('working tree is not clean');
  }
  const sha = git('rev-parse', 'HEAD');
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('invalid HEAD commit SHA');

  const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
  if (branch !== DEFAULT_BRANCH && branch !== 'HEAD') {
    throw new Error(`HEAD must be on ${DEFAULT_BRANCH} or detached HEAD, got ${branch}`);
  }

  const lsRemote = git('ls-remote', 'origin', `refs/heads/${DEFAULT_BRANCH}`);
  const remoteSha = lsRemote.split(/\s+/)[0] ?? '';
  if (remoteSha !== sha) {
    throw new Error(
      `HEAD (${sha}) is not the current origin ${DEFAULT_BRANCH} SHA (${remoteSha || 'missing'})`,
    );
  }

  const pullsPages = JSON.parse(
    run('gh', ['api', `repos/${REPOSITORY}/commits/${sha}/pulls`, '--paginate', '--slurp']),
  );
  const pulls = Array.isArray(pullsPages) ? pullsPages.flat() : [];
  const mergedPull = pulls.find(
    (pr) =>
      pr?.merged_at && pr.base?.ref === DEFAULT_BRANCH && pr.base?.repo?.full_name === REPOSITORY,
  );
  if (!mergedPull) {
    throw new Error(
      `commit ${sha} is not associated with a merged pull request on ${DEFAULT_BRANCH}`,
    );
  }

  return {
    repository: REPOSITORY,
    sha,
    branch,
    pullRequest: mergedPull.number,
    root,
  };
}

export function verifyExactShaCiChecks(
  sha,
  {
    execFile = execFileSync,
    cwd = process.cwd(),
    env = process.env,
    requiredChecks = REQUIRED_CI_CHECKS,
  } = {},
) {
  if (!/^[a-f0-9]{40}$/.test(String(sha ?? ''))) {
    throw new Error('invalid commit SHA for CI check');
  }
  const raw = String(
    execFile(
      'gh',
      ['api', `repos/${REPOSITORY}/commits/${sha}/check-runs`, '--paginate', '--slurp'],
      { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    ),
  ).trim();
  const pages = JSON.parse(raw);
  if (!Array.isArray(pages)) throw new Error('invalid check-runs API response');
  const rawRuns = pages.flatMap((p) => (Array.isArray(p?.check_runs) ? p.check_runs : []));
  if (rawRuns.length === 0) throw new Error('no check runs found for exact release SHA');

  const deploySuiteIds = new Set();
  const deployRunIds = new Set();
  if (rawRuns.some((run) => isDeployCandidateCheckRun(run) && hasActionsSuiteMetadata(run))) {
    const deployRaw = String(
      execFile(
        'gh',
        [
          'api',
          `repos/${REPOSITORY}/actions/workflows/deploy.yml/runs?head_sha=${sha}&per_page=100`,
          '--paginate',
          '--slurp',
        ],
        { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      ),
    ).trim();
    const deployPages = JSON.parse(deployRaw);
    const wfRuns = Array.isArray(deployPages)
      ? deployPages.flatMap((p) => (Array.isArray(p?.workflow_runs) ? p.workflow_runs : []))
      : [];
    for (const wfRun of wfRuns) {
      if (wfRun?.path === '.github/workflows/deploy.yml' && wfRun?.event === 'workflow_dispatch') {
        if (Number.isSafeInteger(wfRun.check_suite_id)) deploySuiteIds.add(wfRun.check_suite_id);
        if (Number.isSafeInteger(wfRun.id)) deployRunIds.add(wfRun.id);
      }
    }
  }

  const runs = rawRuns.filter((run) => {
    if (!isDeployCandidateCheckRun(run)) return true;
    if (!hasActionsSuiteMetadata(run)) return false;
    const suiteId = run?.check_suite?.id;
    const runId = extractActionsRunId(run?.html_url) ?? extractActionsRunId(run?.details_url);
    return !(
      (Number.isSafeInteger(suiteId) && deploySuiteIds.has(suiteId)) ||
      (runId !== null && deployRunIds.has(runId))
    );
  });

  if (runs.length === 0) {
    throw new Error('no non-deploy CI check runs found for exact release SHA');
  }

  for (const run of runs) {
    if (run.status !== 'completed') {
      throw new Error(`check run "${run.name}" is not completed (status=${run.status})`);
    }
    if (!GREEN_CONCLUSIONS.has(run.conclusion)) {
      throw new Error(
        `check run "${run.name}" did not succeed (conclusion=${run.conclusion ?? 'none'})`,
      );
    }
  }

  for (const reqName of requiredChecks) {
    const matched = runs.some((r) => r.name === reqName && r.conclusion === 'success');
    if (!matched) {
      throw new Error(`required check "${reqName}" did not complete with success on ${sha}`);
    }
  }

  return runs.map((r) => ({
    id: r.id,
    name: r.name,
    status: r.status,
    conclusion: r.conclusion,
  }));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const receipt = checkProductionProvenance();
    console.log(JSON.stringify(receipt));
  } catch (error) {
    console.error(`Production provenance refused: ${error.message}`);
    process.exit(1);
  }
}
