import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

const attemptsPrefix = 'aggregate-external-attempt/';

export async function readAggregateExternalAttempts() {
  const { objects } = await env.BUCKET.list({ prefix: attemptsPrefix });
  return Promise.all(
    objects.map(async ({ key }) => (await env.BUCKET.get(key))?.json()),
  );
}

export const requestAggregateExternalProbe = (
  contractVersion: number,
  aggregateId: string,
  payload: { reservationId: `rsv_${string}` },
) =>
  Effect.promise(async () => {
    await env.BUCKET.put(
      attemptsPrefix + crypto.randomUUID(),
      JSON.stringify({ aggregateId, payload }),
    );
    return contractVersion === 1
      ? null
      : {
          providerVersion: contractVersion,
          reservationId: payload.reservationId,
        };
  });
