import { makeExternalContract } from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';

import { deliverDigestDefinitionV1 } from './deliverDigestDefinitionV1.ts';

declare global {
  namespace Cloudflare {
    interface Env {
      BUCKET: R2Bucket;
    }
  }
}

export const deliverDigestV1 = makeExternalContract({
  definition: deliverDigestDefinitionV1,
  request: ({ aggregateId, payload }) =>
    Effect.gen(function* () {
      const { env } = yield* Effect.promise(() => import('cloudflare:workers'));
      const { recipientId, throughIndex } = payload;
      // Give each actual request its own object so a retry cannot hide a second dispatch.
      const key = `team-digest/${aggregateId}/${recipientId}/${throughIndex}/${crypto.randomUUID()}`;
      yield* Effect.promise(() => env.BUCKET.put(key, JSON.stringify(payload)));
      return 'delivered' as const;
    }),
});
