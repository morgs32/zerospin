import { afterEach, beforeEach, describe, expect, it } from '@effect/vitest';
import { makeNodeAuthentication } from '@zerospin/browser/Node/makeNodeAuthentication';
import {
  NodeBackendTimeoutError,
  NodePreparationTimeoutError,
} from '@zerospin/browser/Node/NodeErrors';
import { sessionKey } from '@zerospin/core/Node/sessionKey';
import { makeZerospinError } from '@zerospin/error';
import { vi } from 'vitest';

vi.mock('@zerospin/core/Node/sessionKey', () => ({
  sessionKey: vi.fn(async (identity: unknown) => JSON.stringify(identity)),
}));

const identity = 'account';
const verified = { status: 'verified', value: { identity } } as const;
const verifyAccount = async () => verified;
const frozenCredentials = () => Promise.withResolvers<string>().promise;
const unavailable = { code: 'node-authentication-unavailable' };
const cancelled = { code: 'node-authentication-cancelled' };
const signedOut = { code: 'node-signed-out' };

describe('Node authentication', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('treats a denial thrown by the only credential provider as unavailable', async () => {
    const auth = makeNodeAuthentication({ identity, verify: verifyAccount });
    auth.register({}, async () => {
      throw makeZerospinError('session-access-revoked');
    });
    await expect(auth.authenticate()).rejects.toMatchObject({
      code: 'node-credentials-unavailable',
    });
  });

  // 1. Reject credentials. 2. Resolve the Actor denial ahead of success. 3. Retry.
  it('honors only a bound Actor denial, ahead of a late success', async () => {
    const denied = makeZerospinError('session-access-revoked');
    const refusal = Promise.withResolvers<void>();
    const success = Promise.withResolvers<void>();
    const auth = makeNodeAuthentication({
      identity,
      verify: async (token: string) => {
        if (token === 'deny') {
          await refusal.promise;
          return { status: 'denied' as const, error: denied };
        }
        await success.promise;
        return verified;
      },
    });
    // 1 — A credential callback can throw the same code as the Actor.
    auth.register({}, async () => {
      throw makeZerospinError('session-access-revoked');
    });
    const detach = auth.register({}, async () => 'deny');
    const allow = vi.fn(async () => 'allow');
    auth.register({}, allow);
    const result = auth.authenticate();
    await vi.advanceTimersByTimeAsync(0);
    // 2 — Only the bound Actor can settle this denial.
    refusal.resolve();
    await expect(result).rejects.toBe(denied);
    success.resolve();
    await vi.advanceTimersByTimeAsync(0);
    // 3 — The late success cannot satisfy a new attempt.
    detach();
    await expect(auth.authenticate()).resolves.toEqual(verified.value);
    expect(allow).toHaveBeenCalledTimes(2);
  });

  // 1. Let credentials time out. 2. Settle the retired call before trying again.
  it('retires frozen credentials without duplicating pending work', async () => {
    const credentials = Promise.withResolvers<string>();
    const getAdmission = vi.fn(() => credentials.promise);
    const verify = vi.fn(verifyAccount);
    const auth = makeNodeAuthentication({ identity, verify });
    auth.register({}, getAdmission);
    // 1 — Concurrent callers share the deadline.
    const first = auth.authenticate();
    expect(auth.authenticate()).toBe(first);
    const failure = expect(first).rejects.toMatchObject({
      code: 'node-credentials-timeout',
      extra: { timeoutMs: 5000 },
    });
    await vi.advanceTimersByTimeAsync(5000);
    await failure;
    await expect(auth.authenticate()).rejects.toMatchObject(unavailable);
    expect(getAdmission).toHaveBeenCalledTimes(1);

    // 2 — A stale answer releases the provider without verifying it.
    credentials.resolve(identity);
    await vi.advanceTimersByTimeAsync(0);
    expect(verify).not.toHaveBeenCalled();
    await expect(auth.authenticate()).resolves.toEqual(verified.value);
    expect(getAdmission).toHaveBeenCalledTimes(2);
    expect(verify).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      name: 'backend deadline',
      error: NodeBackendTimeoutError.make({
        extra: {
          endpoint: 'https://zerospin.example',
          operation: 'getSnapshot',
          timeoutMs: 10000,
        },
      }),
    },
    {
      name: 'local preparation',
      error: NodePreparationTimeoutError.make({ extra: { timeoutMs: 5000 } }),
    },
  ])(
    'preserves $name failure beyond another provider deadline',
    async ({ error }) => {
      const reply = Promise.withResolvers<void>();
      const auth = makeNodeAuthentication({
        identity,
        verify: async () => {
          await reply.promise;
          return { status: 'failed', error };
        },
      });
      auth.register({}, frozenCredentials);
      auth.register({}, async () => identity);
      const result = auth.authenticate();
      await vi.advanceTimersByTimeAsync(10000);
      reply.resolve();
      await expect(result).rejects.toBe(error);
    },
  );

  it('allows only a matching verification to win after five seconds', async () => {
    const late = Promise.withResolvers<void>();
    const auth = makeNodeAuthentication({
      identity,
      verify: async (token: string, signal) => {
        if (token === identity) await late.promise;
        return { status: 'verified', value: { identity: token, signal } };
      },
    });
    auth.register({}, frozenCredentials);
    auth.register({}, async () => 'other');
    auth.register({}, async () => identity);
    const result = auth.authenticate();
    await vi.advanceTimersByTimeAsync(6000);
    late.resolve();
    await expect(result).resolves.toMatchObject({
      identity,
      signal: { aborted: true },
    });
  });

  it.each([
    ['wrong identity', { status: 'verified', value: { identity: 'other' } }],
    ['rejected credentials', { status: 'rejected' }],
  ] as const)('refuses %s', async (_name, reply) => {
    const verify = async () => reply;
    const auth = makeNodeAuthentication({ identity, verify });
    auth.register({}, async () => identity);
    await expect(auth.authenticate()).rejects.toMatchObject({
      code: 'node-authentication-rejected',
    });
  });

  it('ignores a denial from a detached provider', async () => {
    const credentials = Promise.withResolvers<string>();
    const auth = makeNodeAuthentication({
      identity,
      verify: async () => ({
        status: 'denied',
        error: makeZerospinError('session-access-revoked'),
      }),
    });
    const detach = auth.register({}, () => credentials.promise);
    const result = auth.authenticate();
    await vi.advanceTimersByTimeAsync(0);
    detach();
    credentials.resolve(identity);
    await expect(result).rejects.toMatchObject(unavailable);
  });

  // 1. Hold the verified key. 2. Detach before the matching answer returns.
  it('rechecks the provider after computing the verified identity key', async () => {
    const entered = Promise.withResolvers<void>();
    const key = Promise.withResolvers<string>();
    // 1 — Only the second lookup belongs to the verified response.
    vi.mocked(sessionKey)
      .mockResolvedValueOnce(identity)
      .mockImplementationOnce(() => {
        entered.resolve();
        return key.promise;
      });
    const auth = makeNodeAuthentication({ identity, verify: verifyAccount });
    const detach = auth.register({}, async () => identity);
    const result = auth.authenticate();
    await entered.promise;
    // 2 — The replacement must supply its own proof.
    detach();
    key.resolve(identity);
    await expect(result).rejects.toMatchObject(unavailable);
    auth.register({}, async () => identity);
    await expect(auth.authenticate()).resolves.toEqual(verified.value);
  });

  // 1. Start reconnect. 2. Independently deny and cancel fresh requests.
  it('requires a fresh Actor decision while reconnect is pending', async () => {
    const credentials = Promise.withResolvers<string>();
    const denied = makeZerospinError('session-access-revoked');
    const auth = makeNodeAuthentication({
      identity,
      verify: async (token: string) =>
        token === identity ? verified : { status: 'denied', error: denied },
    });
    auth.register(
      {},
      vi.fn(async () => 'deny').mockReturnValueOnce(credentials.promise),
    );
    // 1 — Keep the original credentials pending.
    const reconnect = auth.authenticate();
    await vi.advanceTimersByTimeAsync(0);
    // 2 — Fresh attempts bypass reconnect deduplication.
    const controller = new AbortController();
    const { signal } = controller;
    await expect(auth.authenticateFresh(signal)).rejects.toBe(denied);
    controller.abort();
    await expect(auth.authenticateFresh(signal)).rejects.toMatchObject(
      cancelled,
    );
    credentials.resolve(identity);
    await expect(reconnect).resolves.toEqual(verified.value);
  });

  // 1. Sign out during key resolution. 2. Resume only the bound identity.
  it('fences pending authentication and stale resumes across sign-out', async () => {
    const error = makeZerospinError('node-authentication-rejected');
    const provider = vi.fn<() => Promise<string>>().mockRejectedValue(error);
    const auth = makeNodeAuthentication({ identity, verify: verifyAccount });
    auth.register({}, provider);
    auth.register({}, frozenCredentials);
    // 1 — Invalidate both operations before either can use the provider.
    const pending = auth.authenticate();
    const resume = auth.resume(identity);
    auth.clear();
    await expect(pending).rejects.toMatchObject(cancelled);
    await expect(resume).rejects.toMatchObject(cancelled);
    // 2 — A mismatch leaves authentication suspended.
    await expect(auth.resume('other')).rejects.toMatchObject({
      code: 'node-authentication-identity-mismatch',
    });
    await expect(auth.authenticate()).rejects.toMatchObject(signedOut);
    const { signal } = new AbortController();
    await expect(auth.authenticateFresh(signal)).rejects.toMatchObject(
      signedOut,
    );
    expect(provider).not.toHaveBeenCalled();
    await auth.resume(identity);
    const rejected = expect(auth.authenticate()).rejects.toBe(error);
    await vi.advanceTimersByTimeAsync(5000);
    await rejected;
  });
});
