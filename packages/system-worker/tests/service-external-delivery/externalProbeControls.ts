import { makeZerospinError } from '@zerospin/error';
import { env } from 'cloudflare:workers';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';

type IExternalProbePayload = {
  reservationId: `rsv_${string}`;
  mode: 'success' | 'failure' | 'invalid-response' | 'held';
};

export class ExternalProbe extends Context.Service<
  ExternalProbe,
  { readonly version: number }
>()('ExternalProbe') {}

export const externalProbeLayer = (version: number) =>
  Layer.succeed(ExternalProbe, { version });

export const externalProbePayloadBuilds: string[] = [];

export async function waitForProviderRelease(path: string) {
  const deadline = Date.now() + 70_000;
  while (!(await env.PINNED_PROVIDER.head('release/' + path))) {
    if (Date.now() >= deadline) {
      throw new Error('Timed out waiting for ' + path);
    }
    await scheduler.wait(100);
  }
}

export const requestExternalProbe = (
  contractVersion: number,
  payload: IExternalProbePayload,
) =>
  Effect.gen(function* () {
    const { reservationId, mode } = payload;
    const body = JSON.stringify(payload);
    if (reservationId === 'rsv_repeat_write') {
      yield* Effect.promise(() =>
        env.PINNED_PROVIDER.put('reservation/' + reservationId, body),
      );
    }
    const key = `provider/${reservationId}/${contractVersion}/${crypto.randomUUID()}`;
    yield* Effect.promise(() => env.PINNED_PROVIDER.put(key, body));
    if (mode === 'failure') {
      return yield* makeZerospinError({
        code: 'external-request-failed',
        message: 'Provider request failed',
      });
    }
    if (mode === 'invalid-response') return undefined;
    return contractVersion === 1
      ? null
      : { providerVersion: contractVersion, reservationId };
  }).pipe(
    Effect.ensuring(
      payload.mode === 'held'
        ? Effect.promise(() => waitForProviderRelease(payload.reservationId))
        : Effect.void,
    ),
  );
