import { makeZerospinError } from '@zerospin/error';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';

declare global {
  namespace Cloudflare {
    interface Env {
      PINNED_PROVIDER: R2Bucket;
    }
  }
}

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

export async function waitForProviderRelease(path: string) {
  const { env } = await import('cloudflare:workers');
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
    const { env } = yield* Effect.promise(() => import('cloudflare:workers'));
    const { reservationId, mode } = payload;
    const body = JSON.stringify(payload);
    const key = `provider/${reservationId}/${contractVersion}/${crypto.randomUUID()}`;
    yield* Effect.promise(() => env.PINNED_PROVIDER.put(key, body));
    const controls = yield* Effect.promise(async () =>
      (await env.PINNED_PROVIDER.get('control/' + reservationId))?.text(),
    );
    const held = mode === 'held' || controls === 'held';
    if (held || controls === 'idempotent') {
      // One synthetic reservation effect per Instance's bucket and business identifier.
      // The immutable object records the attempt that actually performed the write.
      yield* Effect.promise(() =>
        env.PINNED_PROVIDER.put('reservation/' + reservationId, body, {
          onlyIf: { etagDoesNotMatch: '*' },
          customMetadata: { attempt: key },
        }),
      );
    }
    if (held) {
      yield* Effect.promise(() => waitForProviderRelease(reservationId));
    }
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
  });
