import { makeZerospinError } from '@zerospin/error';
import { env } from 'cloudflare:workers';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';

type IExternalProbePayload = {
  reservationId: `rsv_${string}`;
  mode: 'success' | 'failure' | 'invalid-response' | 'held';
};
interface IExternalProbeAttempt {
  contractVersion: number;
  payload: IExternalProbePayload;
  phase: 'request' | 'finalizer' | 'finished';
}

export class ExternalProbe extends Context.Service<
  ExternalProbe,
  { readonly version: number }
>()('ExternalProbe') {}

export const externalProbeLayer = (version: number) =>
  Layer.succeed(ExternalProbe, { version });

export const externalProbeAttempts: IExternalProbeAttempt[] = [];
export const externalProbePayloadBuilds: string[] = [];
export const externalProbeFailurePayloadBuilds: string[] = [];

export const resetExternalProbeControls = () => {
  externalProbeAttempts.length = 0;
  externalProbePayloadBuilds.length = 0;
  externalProbeFailurePayloadBuilds.length = 0;
};

export const requestExternalProbe = (
  contractVersion: number,
  payload: IExternalProbePayload,
) =>
  Effect.suspend(() => {
    const attempt: IExternalProbeAttempt = {
      contractVersion,
      payload,
      phase: 'request',
    };
    externalProbeAttempts.push(attempt);
    return Effect.gen(function* () {
      if ('ZEROSPIN_OWNER_RELEASE' in env) {
        if (payload.reservationId === 'rsv_repeat_write') {
          yield* Effect.promise(() =>
            env.PINNED_PROVIDER.put(
              'reservation/' + payload.reservationId,
              JSON.stringify(payload),
            ),
          );
        }
        const key = `provider/${payload.reservationId}/${contractVersion}/${crypto.randomUUID()}`;
        yield* Effect.promise(() => env.PINNED_PROVIDER.put(key, ''));
      }
      if (payload.mode === 'failure') {
        return yield* Effect.fail(
          makeZerospinError({
            code: 'external-request-failed',
            message: 'Provider request failed',
          }),
        );
      }
      if (payload.mode === 'invalid-response') return undefined;
      return contractVersion === 1
        ? null
        : {
            providerVersion: contractVersion,
            reservationId: payload.reservationId,
          };
    }).pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          attempt.phase = 'finalizer';
          if (payload.mode === 'held') {
            const key = 'release/' + payload.reservationId;
            const deadline = Date.now() + 70_000;
            while (
              !(yield* Effect.promise(() => env.PINNED_PROVIDER.get(key)))
            ) {
              if (Date.now() >= deadline) {
                return yield* Effect.die(
                  new Error('Timed out waiting for ' + key),
                );
              }
              yield* Effect.promise(() => scheduler.wait(100));
            }
          }
          attempt.phase = 'finished';
        }),
      ),
    );
  });
