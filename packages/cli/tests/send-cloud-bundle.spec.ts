import { createHash, randomBytes, randomUUID } from 'node:crypto';

import { it } from '@effect/vitest';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { afterEach, expect, vi } from 'vitest';

import { deployCloud, getCloudDeployUrl } from '../dist/deploy/deployCloud.js';
import { sendCloudBundle } from '../dist/deploy/sendCloudBundle.js';

const bundle = {
  bundleVersion: 3 as const,
  systemSpec: {
    systemName: 'shopping',
    aggregates: {},
    services: {},
    aggregateAgents: {
      account: { notify: { aggregateVersion: 1, agentVersion: 4 } },
    },
    serviceAgents: {
      orders: { expiry: { serviceVersion: 2, agentVersion: 3 } },
    },
    hash: 'a'.repeat(64),
  },
  modules: [],
};

const sha256 = createHash('sha256')
  .update(JSON.stringify(bundle))
  .digest('hex');

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.each([
  [undefined, 'https://api.zerospin.dev/deploy'],
  ['https://example.test/api', 'https://example.test/api/deploy'],
  ['https://example.test/api/', 'https://example.test/api/deploy'],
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
      expect(request.method).toBe('POST');
      expect(request.redirect).toBe('manual');
      const body = await request.text();
      expect(body === JSON.stringify(bundle)).toBe(true);
      return Response.json({
        attemptId,
        status: 'activated',
        deploymentId: 'deployment-a',
        servingDeploymentId: 'deployment-a',
        sha256: createHash('sha256').update(body).digest('hex'),
      });
    });
    vi.stubGlobal('fetch', fetch);
    await expect(
      sendCloudBundle(deployUrl, bundle, secretKey, attemptId),
    ).resolves.toBe('deployment-a');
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

it.each([
  ['2', 'Upgrade Cloud and redeploy.'],
  ['4', 'Upgrade the Zerospin CLI and redeploy.'],
])(
  'identifies which side to upgrade when Cloud accepts %s',
  async (accepted, message) => {
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response('Unsupported bundle version. Accepted: ' + accepted, {
          status: 422,
        }),
    );
    await expect(
      sendCloudBundle(
        new URL('https://example.test/deploy'),
        bundle,
        'test',
        randomUUID(),
      ),
    ).rejects.toThrow(message);
  },
);

it('requires Cloud to upgrade its incompatible packaged Instance Worker', async () => {
  vi.stubGlobal(
    'fetch',
    async () => new Response('Upgrade Cloud and redeploy.', { status: 503 }),
  );
  await expect(
    sendCloudBundle(getCloudDeployUrl(), bundle, 'test', randomUUID()),
  ).rejects.toThrow('Upgrade Cloud and redeploy.');
});

it.each([
  'Cannot register Aggregate cart. This System instance reserved that name for a Service.',
  'Cannot change accepted release Aggregate account@2. Bump its version.',
  'Cannot replace Agent reminders on Service catalog@1.',
  'Cannot remove Agent expiry on Aggregate shopping-cart@1.',
  'Installed Instance Worker requires a runtime upgrade.',
])(
  'reports the preflight remedy without provider details: %s',
  async reason => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(reason, { status: 409 }))
      .mockResolvedValueOnce(
        new Response(reason + ' provider details', { status: 409 }),
      );
    vi.stubGlobal('fetch', fetch);
    await expect(
      sendCloudBundle(getCloudDeployUrl(), bundle, 'sk_test', randomUUID()),
    ).rejects.toThrow(new Error(reason));
    await expect(
      sendCloudBundle(getCloudDeployUrl(), bundle, 'sk_test', randomUUID()),
    ).rejects.toThrow(
      new Error('Cloud bundle submission failed with HTTP 409.'),
    );
  },
);

it.each([
  {},
  { installation: 'verified' },
  {
    status: 'reused',
    deploymentId: 'sk_private',
    servingDeploymentId: 'sk_private',
  },
  { status: 'activated', deploymentId: 'a', servingDeploymentId: 'b' },
  {
    status: 'activated',
    attemptId: 'other',
    deploymentId: 'a',
    servingDeploymentId: 'a',
  },
])(
  'rejects a matching digest without serving confirmation: %o',
  async receipt => {
    const attemptId = randomUUID();
    vi.stubGlobal('fetch', async () =>
      Response.json({ attemptId, ...receipt, sha256 }),
    );
    await expect(
      sendCloudBundle(getCloudDeployUrl(), bundle, 'test', attemptId),
    ).rejects.toThrow('serving');
  },
);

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
          attemptId,
          status: 'reused',
          deploymentId: 'deployment-a',
          servingDeploymentId: 'deployment-a',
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

it.effect('requires the Instance secret before compiling or submitting', () =>
  Effect.gen(function* () {
    vi.stubEnv('ZEROSPIN_SECRET_KEY', ' ');
    const fetch = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal('fetch', fetch);
    const result = yield* Effect.exit(deployCloud({ cwd: process.cwd() }));
    expect(Exit.isFailure(result) && Cause.squash(result.cause)).toMatchObject({
      code: 'deploy-invalid-config',
      message: 'Set ZEROSPIN_SECRET_KEY before deploying to Cloud.',
    });
    expect(fetch).not.toHaveBeenCalled();
  }),
);

it('follows authenticated progress without resubmitting and confirms the serving ID', async () => {
  const attemptId = randomUUID();
  const url = new URL('https://example.test/cloud/deploy');
  const requests: Request[] = [];
  const progress: string[] = [];
  const statuses = ['accepted', 'workerVerified', 'awaitingReadiness'];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    requests.push(new Request(input, init));
    if (requests.length === 2) throw new TypeError('Lost first progress reply');
    const status = statuses.shift();
    return status
      ? Response.json({ attemptId, sha256, status }, { status: 202 })
      : Response.json({
          attemptId,
          sha256,
          status: 'reused',
          deploymentId: 'same',
          servingDeploymentId: 'same',
        });
  });
  vi.stubGlobal('fetch', fetch);
  await expect(
    sendCloudBundle(url, bundle, 'sk_test', attemptId, message =>
      progress.push(message),
    ),
  ).resolves.toBe('same');
  expect(progress).toEqual([
    `Deployment attempt ${attemptId} accepted.`,
    `Deployment attempt ${attemptId} verified the Instance Worker.`,
    `Deployment attempt ${attemptId} is waiting for readiness.`,
  ]);
  expect(requests.map(request => request.method)).toEqual([
    'POST',
    'GET',
    'GET',
    'GET',
    'GET',
  ]);
  for (const request of requests.slice(1)) {
    expect(request.url).toBe(url.href + '/' + attemptId);
    expect(request.headers.get('Authorization')).toBe('Bearer sk_test');
    expect(request.headers.has('Idempotency-Key')).toBe(false);
    expect(request.redirect).toBe('manual');
  }
});

it.each([
  [
    {
      status: 'failed',
      reason:
        'The provider rejected Agent reminders@1 on Aggregate cart@1 (HTTP 403).',
    },
    'failed. The provider rejected Agent reminders@1 on Aggregate cart@1 (HTTP 403).',
  ],
  [
    {
      status: 'failed',
      reason:
        'Cannot register Service cart. This System instance reserved that name for an Aggregate.',
    },
    'failed. Cannot register Service cart. This System instance reserved that name for an Aggregate.',
  ],
  [
    {
      status: 'failed',
      reason:
        'Cannot initialize Aggregate account@2. Historical command adaptation failed.',
    },
    'failed. Cannot initialize Aggregate account@2. Historical command adaptation failed.',
  ],
  [
    { status: 'superseded', reason: 'A newer deployment is serving.' },
    'was superseded. A newer deployment is serving.',
  ],
  [
    { status: 'activated', deploymentId: 'first', servingDeploymentId: 'new' },
    'was replaced. A different deployment is serving.',
  ],
  [
    { status: 'failed', reason: 'Bearer sk_test' },
    'failed. Cloud could not activate this deployment.',
  ],
] as const)(
  'never reports success on replay of %o',
  async (outcome, reason) => {
    const attemptId = randomUUID();
    vi.stubGlobal('fetch', async () =>
      Response.json({ attemptId, sha256, ...outcome }),
    );
    await expect(
      sendCloudBundle(getCloudDeployUrl(), bundle, 'sk_test', attemptId),
    ).rejects.toThrow(new Error(`Deployment attempt ${attemptId} ${reason}`));
  },
);

it('rejects a mismatched digest on final confirmation', async () => {
  const attemptId = randomUUID();
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      Response.json({ attemptId, sha256, status: 'accepted' }, { status: 202 }),
    )
    .mockResolvedValueOnce(
      Response.json({
        attemptId,
        sha256: '0'.repeat(64),
        status: 'activated',
        deploymentId: 'same',
        servingDeploymentId: 'same',
      }),
    );
  vi.stubGlobal('fetch', fetch);
  await expect(
    sendCloudBundle(getCloudDeployUrl(), bundle, 'sk_test', attemptId),
  ).rejects.toThrow('digest mismatch');
  expect(fetch).toHaveBeenCalledTimes(2);
});

const secret = 'private-token';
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

const longest = 'a'.repeat(128);
const notify = 'Could not install Agent notify@4 on Aggregate account@1';
const hidden = 'Cloud bundle submission failed with HTTP 409.';
const masked = notify + '.';
it.each([
  ['Service name', [{ ...service, serviceName: 'other' }], hidden],
  ['Service version', [{ ...service, serviceVersion: 3 }], hidden],
  ['Service Agent name', [{ ...service, agentName: 'other' }], hidden],
  ['Service Agent version', [{ ...service, agentVersion: 4 }], hidden],
  ['Aggregate name', [{ ...aggregate, aggregateName: 'other' }], hidden],
  ['Aggregate version', [{ ...aggregate, aggregateVersion: 2 }], hidden],
  ['Aggregate Agent name', [{ ...aggregate, agentName: 'other' }], hidden],
  ['Aggregate Agent version', [{ ...aggregate, agentVersion: 5 }], hidden],
  ['empty ID', [{ ...aggregate, aggregateId: '' }], hidden],
  ['extra field', [{ ...aggregate, secret }], hidden],
  ['overlong ID', [{ ...aggregate, aggregateId: longest + 'a' }], masked],
  ['multiline ID', [{ ...aggregate, aggregateId: 'a\nforged' }], masked],
  ['invalid prefix', [{ ...aggregate, aggregateId: '-bad' }], masked],
  ['private key', [{ ...aggregate, aggregateId: 'xSk_key' }], masked],
  ['public key', [{ ...aggregate, aggregateId: 'pk_key' }], masked],
  ['bearer', [{ ...aggregate, aggregateId: 'BeArEr' }], masked],
  ['secret', [{ ...aggregate, aggregateId: 'id-' + secret }], masked],
  [
    'mixed and repeated selections',
    [
      service,
      service,
      { ...service, agentVersion: 4 },
      aggregate,
      { ...aggregate, aggregateId: longest },
    ],
    [
      'Could not install Agent expiry@3 on Service orders@2.',
      notify + ' (acc_123).',
      notify + ' (' + longest + ').',
    ].join('\n'),
  ],
])('filters Agent failures by %s', async (_, identities, message) => {
  const detail = identities
    .map(identity => JSON.stringify(identity) + ': Bearer ' + secret)
    .join('\n');
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response(detail, { status: 409 }));
  vi.stubGlobal('fetch', fetch);
  await expect(
    sendCloudBundle(getCloudDeployUrl(), bundle, secret, randomUUID()),
  ).rejects.toMatchObject({ message });
  expect(fetch).toHaveBeenCalledTimes(1);
});
