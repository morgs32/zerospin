import { createHash, randomBytes } from 'node:crypto';

import { afterEach, expect, it, vi } from 'vitest';

import { getCloudDeployUrl } from '../dist/deploy/deployCloud.js';
import { sendCloudBundle } from '../dist/deploy/sendCloudBundle.js';

const bundle = {
  bundleVersion: 1,
  systemSpec: {
    systemName: 'shopping',
    aggregates: {},
    services: {},
    aggregateAgents: {},
    serviceAgents: {},
    hash: 'a'.repeat(64),
  },
  modules: [],
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.each([
  [undefined, 'https://api.zerospin.dev/deploy'],
  ['http://localhost:9010', 'http://localhost:9010/deploy'],
  ['http://localhost:9010/', 'http://localhost:9010/deploy'],
])(
  'submits the authenticated bundle using Cloud base %s',
  async (base, endpoint) => {
    vi.stubEnv('ZEROSPIN_API_URL', base);
    const deployUrl = getCloudDeployUrl();
    const suffix = randomBytes(32).toString('hex');
    const secretKey = 'sk_org_test.ins_test.' + suffix;
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const request = new Request(input, init);
      expect(
        request.headers.get('Authorization') === 'Bearer ' + secretKey,
      ).toBe(true);
      expect(request.url).toBe(endpoint);
      const body = await request.text();
      expect(body === JSON.stringify(bundle)).toBe(true);
      return Response.json({
        installation: 'verified',
        sha256: createHash('sha256').update(body).digest('hex'),
      });
    });
    vi.stubGlobal('fetch', fetch);
    await sendCloudBundle(deployUrl, bundle, secretKey);
    expect(fetch).toHaveBeenCalledTimes(1);

    fetch.mockResolvedValueOnce(Response.json({ sha256: suffix }));
    const safeMismatch = await sendCloudBundle(
      deployUrl,
      bundle,
      secretKey,
    ).then(
      () => false,
      error =>
        error instanceof Error &&
        error.message.includes('digest mismatch') &&
        !error.message.includes(suffix),
    );
    expect(safeMismatch).toBe(true);

    fetch.mockResolvedValueOnce(Response.json({ sha256: secretKey }));
    const rejectedSafely = await sendCloudBundle(
      deployUrl,
      bundle,
      secretKey,
    ).then(
      () => false,
      error =>
        error instanceof Error &&
        error.message ===
          'Cloud bundle receipt is missing a valid SHA-256 digest.',
    );
    expect(rejectedSafely).toBe(true);
  },
);

it('rejects a matching digest from a receipt-only server', async () => {
  const sha256 = createHash('sha256')
    .update(JSON.stringify(bundle))
    .digest('hex');
  vi.stubGlobal('fetch', async () => Response.json({ sha256 }));
  await expect(
    sendCloudBundle(new URL('http://localhost/deploy'), bundle, 'test'),
  ).rejects.toThrow('installation');
});
