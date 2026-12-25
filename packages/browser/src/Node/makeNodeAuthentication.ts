import { sessionKey } from '@zerospin/core/Node/sessionKey';
import { isZerospinError, makeZerospinError } from '@zerospin/error';

import {
  NodeAuthenticationUnavailableError,
  NodeCredentialsTimeoutError,
} from './NodeErrors.ts';

// Only a verified Session can deny access. An identically named error from the
// credential callback must never authorize removal of local work.
export function rejectCredentialFailure(error: unknown): never {
  if (isZerospinError(error) && error.code === 'session-access-revoked') {
    throw makeZerospinError('node-credentials-unavailable');
  }
  throw error;
}

export type INodeAuthenticationResult<Verified> =
  | { status: 'verified'; value: Verified }
  | { status: 'rejected' }
  | { status: 'denied'; error: unknown }
  | {
      status: 'unavailable';
      reason?: ReturnType<typeof NodeCredentialsTimeoutError.make>;
    }
  | { status: 'failed'; error: unknown };

/** Bound credential providers independently of local preparation and backend verification. */
export function makeNodeAuthentication<
  Admission,
  Verified extends { identity: unknown },
>(props: {
  identity: unknown;
  verify(
    admission: Admission,
    signal: AbortSignal,
  ): Promise<INodeAuthenticationResult<Verified>>;
  timeoutMs?: number;
}) {
  const { identity, verify, timeoutMs = 5000 } = props;
  type IResult = INodeAuthenticationResult<Verified>;
  const providers = new Map<object, () => Promise<Admission>>();
  const pendingReconnects = new Set<object>();
  const rounds = new Set<AbortController>();
  let generation = 0;
  let suspended = false;
  let attempt: Promise<Verified> | undefined;

  /*
   * Reconnect an already bound Node using the providers of its live attachments.
   * 1. Fix the expected identity and cancellation boundary for this round.
   * 2. Race available providers with separate credential deadlines.
   * 3. Accept the first current proof of the complete identity.
   */
  const runAttempt = async (
    round: AbortController,
    started: number,
    pending?: Set<object>,
  ): Promise<Verified> => {
    // 1 — A sign-out must cancel even a round still computing its key.
    const expected = await sessionKey(identity);
    if (round.signal.aborted) {
      throw makeZerospinError('node-authentication-cancelled');
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      let remaining = providers.size;
      let rejected = false;
      let failure: { error: unknown } | null = null;
      let credentialFailure:
        | ReturnType<typeof NodeCredentialsTimeoutError.make>
        | undefined;
      const timers = new Set<ReturnType<typeof setTimeout>>();
      const cleanup = () => {
        for (const timer of timers) clearTimeout(timer);
        round.signal.removeEventListener('abort', cancel);
        round.abort();
      };
      const fail = (error: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      };
      const cancel = () =>
        fail(makeZerospinError('node-authentication-cancelled'));
      round.signal.addEventListener('abort', cancel, { once: true });
      if (remaining === 0) {
        fail(NodeAuthenticationUnavailableError.make());
        return;
      }
      const unavailable = () => {
        remaining -= 1;
        if (remaining === 0) {
          fail(
            failure !== null
              ? failure.error
              : rejected
                ? makeZerospinError('node-authentication-rejected')
                : (credentialFailure ??
                  NodeAuthenticationUnavailableError.make()),
          );
        }
      };

      // 2 — Keep timed-out calls pending until they settle. Otherwise a frozen tab
      // could accumulate a credential request on every retry.
      for (const [attachment, getAdmission] of providers) {
        if (pending?.has(attachment)) {
          unavailable();
          continue;
        }
        pending?.add(attachment);
        const completion = Promise.withResolvers<IResult>();
        let expired = false;
        const timer = setTimeout(() => {
          timers.delete(timer);
          expired = true;
          completion.resolve({
            status: 'unavailable',
            reason: NodeCredentialsTimeoutError.make({
              extra: { timeoutMs },
            }),
          });
        }, timeoutMs);
        timers.add(timer);
        const work = Promise.resolve()
          .then(getAdmission)
          .catch(rejectCredentialFailure)
          .then<IResult>(admission => {
            clearTimeout(timer);
            timers.delete(timer);
            return expired || round.signal.aborted
              ? { status: 'unavailable' }
              : verify(admission, round.signal);
          })
          .catch((error): IResult => ({ status: 'failed', error }));
        void work.then(result => {
          clearTimeout(timer);
          timers.delete(timer);
          completion.resolve(result);
          pending?.delete(attachment);
        });

        // 3 — An attachment may leave while the verified identity is being hashed.
        // Recheck both provider membership and generation after that wait.
        void completion.promise
          .then(async result => {
            if (settled || started !== generation) return;
            if (!providers.has(attachment)) {
              unavailable();
              return;
            }
            // Only verify can report a bound Actor decision. A credential callback
            // that throws the same error code is still just a failed provider.
            if (result.status === 'denied') {
              fail(result.error);
              return;
            }
            if (result.status === 'verified') {
              const matches =
                (await sessionKey(result.value.identity)) === expected;
              if (settled || started !== generation || round.signal.aborted) {
                return;
              }
              if (!providers.has(attachment)) {
                unavailable();
                return;
              }
              if (matches) {
                settled = true;
                cleanup();
                resolve(result.value);
                return;
              }
              rejected = true;
            } else if (result.status === 'rejected') {
              rejected = true;
            } else if (result.status === 'failed') {
              failure ??= { error: result.error };
            } else if (result.status === 'unavailable') {
              credentialFailure ??= result.reason;
            }
            unavailable();
          })
          .catch(error => {
            if (!settled) {
              failure ??= { error };
              unavailable();
            }
          });
      }
    });
  };

  return {
    register(attachment: object, getAdmission: () => Promise<Admission>) {
      providers.set(attachment, getAdmission);
      return () => {
        providers.delete(attachment);
      };
    },
    authenticate(): Promise<Verified> {
      if (suspended) {
        return Promise.reject(makeZerospinError('node-signed-out'));
      }
      if (attempt !== undefined) return attempt;
      const round = new AbortController();
      rounds.add(round);
      const current = runAttempt(round, generation, pendingReconnects);
      attempt = current;
      void current
        .finally(() => {
          rounds.delete(round);
          if (attempt === current) attempt = undefined;
        })
        .catch(() => undefined);
      return current;
    },
    async authenticateFresh(signal: AbortSignal) {
      if (suspended) throw makeZerospinError('node-signed-out');
      // A pending reconnect or disposal can predate revocation or repair.
      // This caller needs an Actor decision made after its own check began.
      const round = new AbortController();
      const cancel = () => round.abort();
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) cancel();
      rounds.add(round);
      try {
        return await runAttempt(round, generation);
      } finally {
        signal.removeEventListener('abort', cancel);
        rounds.delete(round);
      }
    },
    clear() {
      suspended = true;
      generation += 1;
      for (const round of rounds) round.abort();
      attempt = undefined;
    },
    async resume(resumedIdentity: unknown) {
      const started = generation;
      if (
        (await sessionKey(resumedIdentity)) !== (await sessionKey(identity))
      ) {
        throw makeZerospinError('node-authentication-identity-mismatch');
      }
      if (started !== generation) {
        throw makeZerospinError('node-authentication-cancelled');
      }
      suspended = false;
    },
  };
}
