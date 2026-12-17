import { createHash, randomBytes, randomUUID } from 'node:crypto';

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
    const attemptId = randomUUID();
    const suffix = randomBytes(32).toString('hex');
    const secretKey = 'sk_org_test.ins_test.' + suffix;
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const request = new Request(input, init);
      expect(
        request.headers.get('Authorization') === 'Bearer ' + secretKey,
      ).toBe(true);
      expect(request.headers.get('Idempotency-Key')).toBe(attemptId);
      expect(request.url).toBe(endpoint);
      const body = await request.text();
      expect(body === JSON.stringify(bundle)).toBe(true);
      return Response.json({
        installation: 'verified',
        sha256: createHash('sha256').update(body).digest('hex'),
      });
    });
    vi.stubGlobal('fetch', fetch);
    await sendCloudBundle(deployUrl, bundle, secretKey, attemptId);
    expect(fetch).toHaveBeenCalledTimes(1);

    fetch.mockResolvedValueOnce(Response.json({ sha256: suffix }));
    const safeMismatch = await sendCloudBundle(
      deployUrl,
      bundle,
      secretKey,
      attemptId,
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
      attemptId,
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

it('prints the CLI upgrade instruction for an unsupported bundle', async () => {
  vi.stubGlobal(
    'fetch',
    async () =>
      new Response('Unsupported bundle version. Accepted: 2', { status: 422 }),
  );
  await expect(
    sendCloudBundle(
      new URL('https://example.test/deploy'),
      bundle,
      'test',
      randomUUID(),
    ),
  ).rejects.toThrow('Upgrade the Zerospin CLI and redeploy.');
});

it('identifies failed Agent installations from the submitted selections without printing provider errors', async () => {
  const secret = 'sk_' + randomBytes(32).toString('hex');
  const service = {
    serviceName: 'orders',
    serviceVersion: 2,
    agentName: 'expiry',
    agentVersion: 3,
  };
  const aggregate = {
    aggregateName: 'account',
    aggregateVersion: 1,
    aggregateId: 'acc_123',
    agentName: 'notify',
    agentVersion: 4,
  };
  const detail = [
    service,
    aggregate,
    { ...aggregate, aggregateId: secret },
    { ...aggregate, aggregateId: 'acc_123\nforged message' },
    { ...aggregate, aggregateVersion: 2 },
    { ...service, agentVersion: 4 },
    { ...service, agentName: 'unknown' },
  ]
    .map(identity => JSON.stringify(identity) + ': Bearer ' + secret)
    .join('\n');
  vi.stubGlobal('fetch', async () => new Response(detail, { status: 409 }));
  const systemSpec = {
    ...bundle.systemSpec,
    serviceAgents: {
      orders: { expiry: { serviceVersion: 2, agentVersion: 3 } },
    },
    aggregateAgents: {
      account: { notify: { aggregateVersion: 1, agentVersion: 4 } },
    },
  };
  await expect(
    sendCloudBundle(
      getCloudDeployUrl(),
      { ...bundle, systemSpec },
      secret,
      randomUUID(),
    ),
  ).rejects.toThrow(
    new Error(
      [
        'Could not install Agent expiry@3 on Service orders@2.',
        'Could not install Agent notify@4 on Aggregate account@1 (acc_123).',
        'Could not install Agent notify@4 on Aggregate account@1.',
      ].join('\n'),
    ),
  );
  await expect(
    sendCloudBundle(getCloudDeployUrl(), bundle, secret, randomUUID()),
  ).rejects.toThrow(new Error('Cloud bundle submission failed with HTTP 409.'));
});

it('rejects a matching digest from a receipt-only server', async () => {
  const sha256 = createHash('sha256')
    .update(JSON.stringify(bundle))
    .digest('hex');
  vi.stubGlobal('fetch', async () => Response.json({ sha256 }));
  await expect(
    sendCloudBundle(
      new URL('http://localhost/deploy'),
      bundle,
      'test',
      randomUUID(),
    ),
  ).rejects.toThrow('installation');
});

it.each(['headers', 'body'] as const)(
  'resends the same bytes and attempt ID once after losing the response %s',
  async phase => {
    const body = JSON.stringify(bundle);
    const attemptId = randomUUID();
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementationOnce(async () => {
        if (phase === 'headers') throw new TypeError('connection reset');
        return new Response(
          new globalThis.ReadableStream({
            start(controller) {
              controller.error(new TypeError('connection reset'));
            },
          }),
        );
      })
      .mockResolvedValueOnce(
        Response.json({
          installation: 'verified',
          sha256: createHash('sha256').update(body).digest('hex'),
        }),
      );
    vi.stubGlobal('fetch', fetch);
    await sendCloudBundle(
      new URL('http://localhost/deploy'),
      bundle,
      'test',
      attemptId,
    );
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const [input, init] of fetch.mock.calls) {
      const request = new Request(input, init);
      expect(await request.text()).toBe(body);
      expect(request.headers.get('Idempotency-Key')).toBe(attemptId);
    }
  },
);

it('stops after the second transport failure', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockRejectedValue(new TypeError('connection reset'));
  vi.stubGlobal('fetch', fetch);
  await expect(
    sendCloudBundle(
      new URL('http://localhost/deploy'),
      bundle,
      'test',
      randomUUID(),
    ),
  ).rejects.toThrow('before receiving a response');
  expect(fetch).toHaveBeenCalledTimes(2);
});

it.each([
  [
    'Cloudflare rejected the Instance Worker upload (HTTP 403).',
    'Cloudflare rejected the Instance Worker upload (HTTP 403).',
  ],
  [
    'Cloudflare rejected the Instance Worker upload (HTTP 500).',
    'Cloud bundle submission failed with HTTP 502.',
  ],
  [
    'Cloudflare rejected the Instance Worker upload (HTTP 403). vendor details',
    'Cloud bundle submission failed with HTTP 502.',
  ],
])(
  'rejects the HTTP response once and only reports allowed details: %s',
  async (detail, message) => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(detail, { status: 502 }));
    vi.stubGlobal('fetch', fetch);
    await expect(
      sendCloudBundle(
        new URL('http://localhost/deploy'),
        bundle,
        'test',
        randomUUID(),
      ),
    ).rejects.toThrow(message);
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);

it('does not retry a complete malformed receipt', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(new Response('{'));
  vi.stubGlobal('fetch', fetch);
  await expect(
    sendCloudBundle(
      new URL('http://localhost/deploy'),
      bundle,
      'test',
      randomUUID(),
    ),
  ).rejects.toThrow('missing a valid SHA-256 digest');
  expect(fetch).toHaveBeenCalledTimes(1);
});
