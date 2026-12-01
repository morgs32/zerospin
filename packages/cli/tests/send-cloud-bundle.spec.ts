import { createHash, randomBytes } from 'node:crypto';

import { afterEach, expect, it, vi } from 'vitest';

import { sendCloudBundle } from '../dist/deploy/sendCloudBundle.js';

const url = new URL('https://cloud.zerospin.localhost/api/deploy');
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

afterEach(() => vi.unstubAllGlobals());

it('authenticates the submission and verifies the receipt for the bundle bytes', async () => {
  const suffix = randomBytes(32).toString('hex');
  const secretKey = 'sk_org_test.ins_test.' + suffix;
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const request = new Request(input, init);
    expect(request.headers.get('Authorization') === 'Bearer ' + secretKey).toBe(
      true,
    );
    const body = await request.text();
    expect(body === JSON.stringify(bundle)).toBe(true);
    return Response.json({
      installation: 'verified',
      sha256: createHash('sha256').update(body).digest('hex'),
    });
  });
  vi.stubGlobal('fetch', fetch);
  await sendCloudBundle(url, bundle, secretKey);
  expect(fetch).toHaveBeenCalledTimes(1);

  fetch.mockResolvedValueOnce(Response.json({ sha256: suffix }));
  const safeMismatch = await sendCloudBundle(url, bundle, secretKey).then(
    () => false,
    error =>
      error instanceof Error &&
      error.message.includes('digest mismatch') &&
      !error.message.includes(suffix),
  );
  expect(safeMismatch).toBe(true);

  fetch.mockResolvedValueOnce(Response.json({ sha256: secretKey }));
  const rejectedSafely = await sendCloudBundle(url, bundle, secretKey).then(
    () => false,
    error =>
      error instanceof Error &&
      error.message ===
        'Cloud bundle receipt is missing a valid SHA-256 digest.',
  );
  expect(rejectedSafely).toBe(true);
});

it('rejects a matching digest from a receipt-only server', async () => {
  const sha256 = createHash('sha256')
    .update(JSON.stringify(bundle))
    .digest('hex');
  vi.stubGlobal('fetch', async () => Response.json({ sha256 }));
  await expect(sendCloudBundle(url, bundle, 'test')).rejects.toThrow(
    'installation',
  );
});
