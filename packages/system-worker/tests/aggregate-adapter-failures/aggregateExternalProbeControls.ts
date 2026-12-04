import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

const attemptsPrefix = 'aggregate-external-attempt/';

export async function readAggregateExternalAttempts() {
  return (await env.BUCKET.list({ prefix: attemptsPrefix })).objects;
}

export const requestAggregateExternalProbe = (
  contractVersion: number,
  payload: { reservationId: `rsv_${string}` },
) =>
  Effect.promise(async () => {
    await env.BUCKET.put(
      attemptsPrefix + crypto.randomUUID(),
      JSON.stringify(payload),
    );
    return contractVersion === 1
      ? null
      : {
          providerVersion: contractVersion,
          reservationId: payload.reservationId,
        };
  });
