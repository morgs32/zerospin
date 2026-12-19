import { afterEach, beforeEach, describe, expect, it } from '@effect/vitest';
import { makeNodeAuthentication } from '@zerospin/browser/Node/makeNodeAuthentication';
import {
  NodeBackendTimeoutError,
  NodePreparationTimeoutError,
} from '@zerospin/browser/Node/NodeErrors';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import { vi } from 'vitest';

vi.mock('@zerospin/core/Node/sessionKey', () => ({
  sessionKey: async (identity: unknown) => JSON.stringify(identity),
}));

describe('Node authentication deadlines', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /*
   * 1. Fail one credential source while two Actor replies are still pending.
   * 2. Deliver denial before success and drain the old verification.
   * 3. Verify the remaining provider can serve a new round.
   */
  it.effect(
    'ends the current attempt as soon as a bound Actor denies access',
    () =>
      Effect.promise(async () => {
        // 1 — Only the verifier can report Actor denial.
        const denied = makeZerospinError('session-access-revoked');
        const refusal = Promise.withResolvers<void>();
        const success = Promise.withResolvers<void>();
        const authentication = makeNodeAuthentication({
          identity: 'account',
          verify: async (token: string) => {
            if (token === 'deny') {
              await refusal.promise;
              return { status: 'denied' as const, error: denied };
            }
            await success.promise;
            return {
              status: 'verified' as const,
              value: { identity: 'account' },
            };
          },
        });
        authentication.register({}, async () => {
          throw makeZerospinError('node-credentials-unavailable');
        });
        const remove = authentication.register({}, async () => 'deny');
        authentication.register({}, async () => 'allow');
        const result = authentication.authenticate().catch(error => error);
        await vi.advanceTimersByTimeAsync(0);
        // 2 — The earlier error and later success cannot mask the denial.
        refusal.resolve();
        await vi.advanceTimersByTimeAsync(0);
        expect(await result).toBe(denied);
        success.resolve();
        await vi.advanceTimersByTimeAsync(0);

        // 3 — The old response cannot satisfy a new attempt.
        remove();
        await expect(authentication.authenticate()).resolves.toMatchObject({
          identity: 'account',
        });
      }),
  );

  it.effect('retires frozen credentials without duplicating pending work', () =>
    Effect.promise(async () => {
      const credentials = Promise.withResolvers<string>();
      const getAdmission = vi.fn(() => credentials.promise);
      const verify = vi.fn(async () => ({
        status: 'verified' as const,
        value: { identity: 'account' },
      }));
      const authentication = makeNodeAuthentication({
        identity: 'account',
        verify,
      });
      authentication.register({}, getAdmission);
      const first = authentication.authenticate();
      expect(authentication.authenticate()).toBe(first);
      const failure = first.catch(error => error);
      await vi.advanceTimersByTimeAsync(5000);
      expect(await failure).toMatchObject({
        code: 'node-credentials-timeout',
        extra: { timeoutMs: 5000 },
      });
      await expect(authentication.authenticate()).rejects.toMatchObject({
        code: 'node-authentication-unavailable',
      });
      expect(getAdmission).toHaveBeenCalledTimes(1);

      credentials.resolve('credentials');
      await vi.advanceTimersByTimeAsync(0);
      expect(verify).not.toHaveBeenCalled();
      await expect(authentication.authenticate()).resolves.toEqual({
        identity: 'account',
      });
      expect(getAdmission).toHaveBeenCalledTimes(2);
      expect(verify).toHaveBeenCalledTimes(1);
    }),
  );

  it.effect('retains a backend timeout beyond another provider deadline', () =>
    Effect.promise(async () => {
      const failure = NodeBackendTimeoutError.make({
        extra: {
          endpoint: 'https://zerospin.example',
          operation: 'getSnapshot',
          timeoutMs: 10000,
        },
      });
      const authentication = makeNodeAuthentication({
        identity: 'account',
        verify: () =>
          new Promise<{ status: 'failed'; error: unknown }>(resolve => {
            setTimeout(
              () => resolve({ status: 'failed', error: failure }),
              10000,
            );
          }),
      });
      authentication.register({}, () => new Promise<string>(() => undefined));
      authentication.register({}, async () => 'credentials');
      let settled = false;
      const result = authentication.authenticate().catch(error => {
        settled = true;
        return error;
      });
      await vi.advanceTimersByTimeAsync(5000);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(5000);
      expect(await result).toBe(failure);
    }),
  );

  it.effect('allows a matching verification to win after five seconds', () =>
    Effect.promise(async () => {
      const authentication = makeNodeAuthentication({
        identity: 'account',
        verify: (admission: string, signal) =>
          new Promise<{
            status: 'verified';
            value: { identity: string; signal: AbortSignal };
          }>(resolve => {
            setTimeout(
              () =>
                resolve({
                  status: 'verified',
                  value: { identity: admission, signal },
                }),
              admission === 'account' ? 6000 : 0,
            );
          }),
      });
      authentication.register({}, () => new Promise<string>(() => undefined));
      authentication.register({}, async () => 'wrong-account');
      authentication.register({}, async () => 'account');
      const result = authentication.authenticate();
      await vi.advanceTimersByTimeAsync(6000);
      const verified = await result;
      expect(verified.identity).toBe('account');
      expect(verified.signal.aborted).toBe(true);
    }),
  );

  it.effect(
    'preserves concrete failures, detachment, and sign-out fencing',
    () =>
      Effect.promise(async () => {
        const localFailure = NodePreparationTimeoutError.make({
          extra: { timeoutMs: 5000 },
        });
        const credentials = Promise.withResolvers<string>();
        const verify = vi.fn(async () => ({
          status: 'failed' as const,
          error: localFailure,
        }));
        const authentication = makeNodeAuthentication({
          identity: 'account',
          verify,
        });
        const detach = authentication.register({}, () => credentials.promise);
        const detached = authentication.authenticate().catch(error => error);
        await vi.advanceTimersByTimeAsync(0);
        detach();
        credentials.resolve('credentials');
        expect(await detached).toMatchObject({
          code: 'node-authentication-unavailable',
        });
        const detachLocal = authentication.register(
          {},
          async () => 'credentials',
        );
        await expect(authentication.authenticate()).rejects.toBe(localFailure);
        detachLocal();

        const concrete = makeZerospinError('node-authentication-rejected');
        authentication.register({}, async () => {
          throw concrete;
        });
        authentication.register({}, () => new Promise<string>(() => undefined));
        const rejected = authentication.authenticate().catch(error => error);
        await vi.advanceTimersByTimeAsync(5000);
        expect(await rejected).toBe(concrete);

        const cancelled = authentication.authenticate().catch(error => error);
        authentication.clear();
        expect(await cancelled).toMatchObject({
          code: 'node-authentication-cancelled',
        });
        await expect(authentication.authenticate()).rejects.toMatchObject({
          code: 'node-signed-out',
        });
        await expect(authentication.resume('other')).rejects.toMatchObject({
          code: 'node-authentication-identity-mismatch',
        });
        await authentication.resume('account');
        await expect(authentication.authenticate()).rejects.toBe(concrete);
      }),
  );
});
