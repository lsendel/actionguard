import { describe, expect, it } from 'vitest';
import worker from '../src/index.js';
import type { Env } from '../src/types.js';

function createEnv(versionId?: string): Env {
  return {
    actionguard_db: undefined as unknown as D1Database,
    actionguard_evidence: undefined as unknown as R2Bucket,
    ...(versionId ? { ACTIONGUARD_VERSION: { id: versionId } } : {}),
  };
}

describe('x-actionguard-worker-version response header', () => {
  it('emits x-actionguard-worker-version on 200 responses when ACTIONGUARD_VERSION is bound', async () => {
    const versionId = '8f3e9b1a-2c4d-4e5f-9a1b-7c8d9e0f1a2b';
    const homeRes = await worker.fetch(
      new Request('https://actionguard.ai/'),
      createEnv(versionId),
    );
    expect(homeRes.status).toBe(200);
    expect(homeRes.headers.get('x-actionguard-worker-version')).toBe(versionId);

    const statusRes = await worker.fetch(
      new Request('https://actionguard.ai/status'),
      createEnv(versionId),
    );
    expect(statusRes.status).toBe(200);
    expect(statusRes.headers.get('x-actionguard-worker-version')).toBe(versionId);
  });

  it('emits x-actionguard-worker-version on 301 canonical domain redirects', async () => {
    const versionId = 'c1d2e3f4-5678-4abc-9def-0123456789ab';
    const redirectRes = await worker.fetch(
      new Request('https://action-guard.com/status'),
      createEnv(versionId),
    );
    expect(redirectRes.status).toBe(301);
    expect(redirectRes.headers.get('location')).toBe('https://actionguard.ai/status');
    expect(redirectRes.headers.get('x-actionguard-worker-version')).toBe(versionId);
  });

  it('omits x-actionguard-worker-version cleanly when ACTIONGUARD_VERSION is absent', async () => {
    const res = await worker.fetch(new Request('https://actionguard.ai/'), createEnv());
    expect(res.status).toBe(200);
    expect(res.headers.get('x-actionguard-worker-version')).toBeNull();
  });
});
