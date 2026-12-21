import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseDeployArgs, runDeploy } from './deploy-worker.mjs';
import { normalizeOrigin, verifyExactShaCiChecks } from './guard-production-provenance.mjs';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

describe('ActionGuard production deploy provenance & readback guards', () => {
  it('normalizes HTTPS and SSH GitHub origin URLs', () => {
    expect(normalizeOrigin('https://github.com/lsendel/actionguard.git')).toBe(
      'github.com/lsendel/actionguard',
    );
    expect(normalizeOrigin('git@github.com:lsendel/actionguard.git')).toBe(
      'github.com/lsendel/actionguard',
    );
    expect(normalizeOrigin('http://github.com/lsendel/actionguard.git')).toBe('');
  });

  it('rejects missing or invalid --expected-sha and ambiguous mode flags', () => {
    expect(() => parseDeployArgs(['--check'])).toThrow(/expected-sha/);
    expect(() => parseDeployArgs(['--check', '--deploy', '--expected-sha', SHA_A])).toThrow(
      /Usage:/,
    );
    expect(parseDeployArgs(['--deploy', '--expected-sha', SHA_A])).toEqual({
      mode: '--deploy',
      expectedSha: SHA_A,
    });
  });

  it('ignores deploy.yml check-runs while requiring Lint, Test & Protocol Audit success', () => {
    const calls: string[] = [];
    const execFile = (_cmd: string, args: string[]) => {
      const endpoint = args[1] ?? '';
      calls.push(endpoint);
      if (endpoint.endsWith('/check-runs')) {
        return JSON.stringify([
          {
            check_runs: [
              {
                id: 1,
                name: 'Lint, Test & Protocol Audit',
                status: 'completed',
                conclusion: 'success',
              },
              {
                id: 2,
                name: 'deploy',
                status: 'in_progress',
                conclusion: null,
                check_suite: { id: 99 },
                html_url: 'https://github.com/lsendel/actionguard/actions/runs/500/job/2',
              },
              {
                id: 3,
                name: 'validate',
                status: 'queued',
                conclusion: null,
                check_suite: { id: 100 },
                html_url: 'https://github.com/lsendel/actionguard/actions/runs/501/job/3',
              },
            ],
          },
        ]);
      }
      if (endpoint.includes('/actions/workflows/deploy.yml/runs')) {
        return JSON.stringify([
          {
            workflow_runs: [
              {
                id: 500,
                check_suite_id: 99,
                path: '.github/workflows/deploy.yml',
                event: 'workflow_dispatch',
              },
              {
                id: 501,
                check_suite_id: 100,
                path: '.github/workflows/deploy.yml',
                event: 'workflow_dispatch',
              },
            ],
          },
        ]);
      }
      throw new Error(`unexpected gh api call: ${endpoint}`);
    };

    const verified = verifyExactShaCiChecks(SHA_A, { execFile });
    expect(verified).toEqual([
      {
        id: 1,
        name: 'Lint, Test & Protocol Audit',
        status: 'completed',
        conclusion: 'success',
      },
    ]);
    expect(calls.some((c) => c.includes('/actions/workflows/deploy.yml/runs'))).toBe(true);
  });

  it('fails closed when a non-deploy workflow defines a failing job named deploy', () => {
    const execFile = (_cmd: string, args: string[]) => {
      const endpoint = args[1] ?? '';
      if (endpoint.endsWith('/check-runs')) {
        return JSON.stringify([
          {
            check_runs: [
              {
                id: 1,
                name: 'Lint, Test & Protocol Audit',
                status: 'completed',
                conclusion: 'success',
              },
              {
                id: 2,
                name: 'deploy',
                status: 'completed',
                conclusion: 'failure',
                check_suite: { id: 777 },
                html_url: 'https://github.com/lsendel/actionguard/actions/runs/7770/job/2',
              },
            ],
          },
        ]);
      }
      return JSON.stringify([{ workflow_runs: [] }]);
    };

    expect(() => verifyExactShaCiChecks(SHA_A, { execFile })).toThrow(
      /check run "deploy" did not succeed/,
    );
  });

  it('refuses deploy when checked-out SHA differs from --expected-sha and verifies live readback on --deploy', async () => {
    await expect(
      runDeploy(['--check', '--expected-sha', SHA_B], {
        check: () => ({
          repository: 'lsendel/actionguard',
          sha: SHA_A,
          branch: 'HEAD',
          pullRequest: 8,
          root: '/repo',
        }),
        log: () => {},
      }),
    ).rejects.toThrow(/does not match --expected-sha/);

    const deployedVersion = '99999999-aaaa-4bbb-8ccc-dddddddddddd';
    const commands: string[] = [];
    const receipt = await runDeploy(['--deploy', '--expected-sha', SHA_A], {
      check: () => ({
        repository: 'lsendel/actionguard',
        sha: SHA_A,
        branch: 'HEAD',
        pullRequest: 8,
        root: '/repo',
      }),
      ci: () => [
        { id: 1, name: 'Lint, Test & Protocol Audit', status: 'completed', conclusion: 'success' },
      ],
      run: (cmd: string, args: string[]) => {
        commands.push(`${cmd} ${args.join(' ')}`);
        if (args[0] === 'status') return '';
        if (args[0] === 'deployments') {
          return JSON.stringify([
            { id: 'dep-1', versions: [{ version_id: deployedVersion, percentage: 100 }] },
          ]);
        }
        return '';
      },
      fetchFn: async (input: string | URL | Request) => {
        const url = String(input);
        if (url.startsWith('https://action-guard.com/status')) {
          return new Response(null, {
            status: 301,
            headers: {
              location: 'https://actionguard.ai/status',
              'x-actionguard-worker-version': deployedVersion,
            },
          });
        }
        return new Response('OK', {
          status: 200,
          headers: { 'x-actionguard-worker-version': deployedVersion },
        });
      },
      sleep: async () => {},
      log: () => {},
    });

    expect(receipt.versionId).toBe(deployedVersion);
    expect(commands.some((c) => c.includes(`--message master ${SHA_A} PR #8`))).toBe(true);
  });

  it('retries wrangler deployments list when Cloudflare API lags behind newly uploaded message', async () => {
    const staleVersion = '11111111-aaaa-4bbb-8ccc-dddddddddddd';
    const freshVersion = '22222222-aaaa-4bbb-8ccc-dddddddddddd';
    let listCalls = 0;

    const receipt = await runDeploy(['--deploy', '--expected-sha', SHA_A], {
      check: () => ({
        repository: 'lsendel/actionguard',
        sha: SHA_A,
        branch: 'master',
        pullRequest: 9,
        root: '/repo',
      }),
      ci: () => [
        { id: 1, name: 'Lint, Test & Protocol Audit', status: 'completed', conclusion: 'success' },
      ],
      run: (_cmd: string, args: string[]) => {
        if (args[0] === 'status') return '';
        if (args[0] === 'deployments') {
          listCalls += 1;
          if (listCalls === 1) {
            return JSON.stringify([
              {
                id: 'dep-old',
                annotations: { 'workers/message': `master ${SHA_B} PR #8` },
                versions: [{ version_id: staleVersion, percentage: 100 }],
              },
            ]);
          }
          return JSON.stringify([
            {
              id: 'dep-old',
              annotations: { 'workers/message': `master ${SHA_B} PR #8` },
              versions: [{ version_id: staleVersion, percentage: 100 }],
            },
            {
              id: 'dep-new',
              annotations: { 'workers/message': `master ${SHA_A} PR #9` },
              versions: [{ version_id: freshVersion, percentage: 100 }],
            },
          ]);
        }
        return '';
      },
      fetchFn: async (input: string | URL | Request) => {
        const url = String(input);
        if (url.startsWith('https://action-guard.com/status')) {
          return new Response(null, {
            status: 301,
            headers: {
              location: 'https://actionguard.ai/status',
              'x-actionguard-worker-version': freshVersion,
            },
          });
        }
        return new Response('OK', {
          status: 200,
          headers: { 'x-actionguard-worker-version': freshVersion },
        });
      },
      sleep: async () => {},
      log: () => {},
    });

    expect(listCalls).toBe(2);
    expect(receipt.deploymentId).toBe('dep-new');
    expect(receipt.versionId).toBe(freshVersion);
  });

  it('locks deploy.yml permissions, typed confirmation, and cache-busted post-deploy probes', () => {
    const workflow = readFileSync(
      new URL('../.github/workflows/deploy.yml', import.meta.url),
      'utf8',
    );
    expect(workflow).toMatch(
      /permissions:\s*\n\s*actions:\s*read\s*\n\s*contents:\s*read\s*\n\s*checks:\s*read\s*\n\s*pull-requests:\s*read/,
    );
    expect(workflow).toContain('expected="deploy actionguard"');
    expect(workflow).toContain('PROBE_URL: https://actionguard.ai/status');
    expect(workflow).toContain('REDIRECT_PROBE_URL: https://action-guard.com/status');
    expect(workflow).toContain('x-actionguard-worker-version');
  });
});
