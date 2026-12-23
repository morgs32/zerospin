import { hash, randomUUID } from 'node:crypto';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { getCloudDeployUrl } from '../dist/deploy/deployCloud.js';
import { sendCloudBundle } from '../dist/deploy/sendCloudBundle.js';

const bundle = {
  bundleVersion: 1,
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
const body = JSON.stringify(bundle);
const sha256 = hash('sha256', body);
const endpoint = new URL('https://example.test/deploy');
const secret = 'private-token';
const fetch = vi.fn<typeof globalThis.fetch>();

beforeEach(() => {
  vi.stubGlobal('fetch', fetch.mockReset());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.each([
  [undefined, 'https://api.zerospin.dev/deploy'],
  ['https://example.test/api', 'https://example.test/api/deploy'],
  ['https://example.test/api/', 'https://example.test/api/deploy'],
])('resolves the deployment URL from %s', (base, expected) => {
  vi.stubEnv('ZEROSPIN_API_URL', base);
  expect(getCloudDeployUrl().href).toBe(expected);
});

const verified = { installation: 'verified', sha256 };
const reset = new TypeError('connection reset');
it.each([
  ['success', async () => Response.json(verified), 1],
  ['lost headers', () => Promise.reject(reset), 2],
  [
    'lost body',
    async () =>
      new Response(
        new globalThis.ReadableStream({
          start(controller) {
            controller.error(reset);
          },
        }),
      ),
    2,
  ],
])('keeps the same authenticated POST on %s', async (_, first, count) => {
  const attemptId = randomUUID();
  const posts: Request[] = [];
  fetch.mockImplementation(async (input, init) => {
    posts.push(new Request(input, init));
    return posts.length === 1 ? first() : Response.json(verified);
  });
  await sendCloudBundle(endpoint, bundle, secret, attemptId);
  expect(posts).toHaveLength(count);
  for (const request of posts) {
    expect(request.url).toBe(endpoint.href);
    expect(request.method).toBe('POST');
    expect(request.redirect).toBe('manual');
    expect(request.headers.get('Authorization')).toBe('Bearer ' + secret);
    expect(request.headers.get('Idempotency-Key')).toBe(attemptId);
    expect(await request.text()).toBe(body);
  }
});

it('stops after the second transport failure', async () => {
  fetch.mockRejectedValue(reset);
  await expect(
    sendCloudBundle(endpoint, bundle, secret, randomUUID()),
  ).rejects.toMatchObject({
    message: 'Cloud bundle submission failed before receiving a response.',
  });
  expect(fetch).toHaveBeenCalledTimes(2);
});

const invalidDigest = 'Cloud bundle receipt is missing a valid SHA-256 digest.';
const unverified = 'Cloud did not verify the Instance Worker installation.';
const upload = 'Cloudflare rejected the Instance Worker upload (HTTP 403).';
const failed = 'Cloud bundle submission failed with HTTP 502.';
const upgrade = 'Upgrade the Zerospin CLI and redeploy.';
const mismatch = 'Cloud bundle digest mismatch: sent ' + sha256 + '.';
const wrong = JSON.stringify({ ...verified, sha256: 'b'.repeat(64) });
const pending = JSON.stringify({ sha256, installation: 'pending' });
const unsupported = 'Unsupported bundle version. Accepted: 2';
const rejected = 'Cloud bundle submission failed with HTTP 422.';
it.each([
  ['malformed JSON', 200, '{', invalidDigest],
  ['short', 200, JSON.stringify({ sha256: 'a'.repeat(63) }), invalidDigest],
  ['long', 200, JSON.stringify({ sha256: 'a'.repeat(65) }), invalidDigest],
  ['non-hex', 200, JSON.stringify({ sha256: 'X'.repeat(64) }), invalidDigest],
  ['secret echo', 200, JSON.stringify({ sha256: secret }), invalidDigest],
  ['digest mismatch', 200, wrong, mismatch],
  ['receipt only', 200, JSON.stringify({ sha256 }), unverified],
  ['pending installation', 200, pending, unverified],
  ['unsupported version', 422, unsupported, upgrade],
  ['upgrade advice', 422, upgrade, upgrade],
  ['untrusted advice', 422, unsupported + ', private', rejected],
  ['allowed rejection', 502, upload, upload],
  ['unknown rejection', 502, upload.replace('403', '500'), failed],
  ['vendor detail', 502, upload + ' vendor details', failed],
  ['secret', 502, 'SYSTEM_REPO expected now, observed sk_token', failed],
  ['key', 502, 'SERVICE_CHAIN expected pk_token, observed old', failed],
])('filters %s (%i)', async (_, status, detail, message) => {
  fetch.mockResolvedValueOnce(new Response(detail, { status }));
  await expect(
    sendCloudBundle(endpoint, bundle, secret, randomUUID()),
  ).rejects.toMatchObject({ message });
  expect(fetch).toHaveBeenCalledTimes(1);
});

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
  fetch.mockResolvedValueOnce(new Response(detail, { status: 409 }));
  await expect(
    sendCloudBundle(endpoint, bundle, secret, randomUUID()),
  ).rejects.toMatchObject({ message });
  expect(fetch).toHaveBeenCalledTimes(1);
});
