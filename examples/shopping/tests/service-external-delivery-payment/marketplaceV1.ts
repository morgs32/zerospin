import { makeZerospinError } from '@zerospin/error';
import { makeService } from '@zerospin/sdk/server';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';

import { marketplaceService } from '../../src/zerospin/services/marketplace/marketplaceService.ts';
import { marketplaceServiceReleaseV1 } from '../../src/zerospin/services/marketplace/marketplaceServiceReleaseV1.ts';
import { ShoppingProviders } from '../../src/zerospin/ShoppingProviders.ts';
import { ShoppingProvidersLive } from '../../src/zerospin/ShoppingProvidersLive.ts';

declare global {
  namespace Cloudflare {
    interface Env {
      PINNED_PROVIDER: R2Bucket;
    }
  }
}

const paymentProvider = Layer.effect(
  ShoppingProviders,
  Effect.gen(function* () {
    const provider = yield* ShoppingProviders;
    return {
      ...provider,
      pay: Effect.fn(function* (payload: Parameters<typeof provider.pay>[0]) {
        const { key, total } = payload;
        const bucket = env.PINNED_PROVIDER;
        const request = JSON.stringify(payload);
        yield* Effect.promise(() =>
          bucket.put('payment-call/' + crypto.randomUUID(), request),
        );
        if (yield* Effect.promise(() => bucket.head('fail-payment-request'))) {
          return yield* makeZerospinError({
            code: 'fixture-payment-request-failed',
            message: 'The provider request failed before recording a charge.',
          });
        }
        if (yield* Effect.promise(() => bucket.head('decline-payment'))) {
          return {
            key,
            total,
            state: 'declined' as const,
            reference: `decline:${key}`,
            evidence: 'fixture-decline',
          };
        }
        yield* Effect.promise(() =>
          bucket.put('payment-charge/' + key, request, {
            onlyIf: { etagDoesNotMatch: '*' },
          }),
        );
        if (yield* Effect.promise(() => bucket.head('lose-payment-reply'))) {
          return yield* makeZerospinError({
            code: 'fixture-payment-reply-lost',
            message:
              'The provider committed the charge before losing its reply.',
          });
        }
        return yield* provider.pay(payload);
      }),
    };
  }),
).pipe(Layer.provide(ShoppingProvidersLive));

export const marketplaceV1 = makeService({
  definition: marketplaceService,
  version: marketplaceServiceReleaseV1.version,
  models: marketplaceServiceReleaseV1.models,
  contracts: {
    ...marketplaceServiceReleaseV1.contracts,
  },
  scheduledContracts: marketplaceServiceReleaseV1.scheduledContracts,
  onEvaluatedCommand: marketplaceServiceReleaseV1.onEvaluatedCommand,
  extensions: marketplaceServiceReleaseV1.extensions,
  external: marketplaceServiceReleaseV1.external,
  actors: marketplaceServiceReleaseV1.actors,
  layer: paymentProvider,
});
