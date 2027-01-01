import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import { checkoutAuthorization } from './checkoutAuthorizationDefinitionV1.ts';
import { PaymentProvider } from './paymentLayer.ts';
import { recordCheckoutAuthorization } from './recordCheckoutAuthorizationV1.ts';

export const checkoutAuthorizationV1 = makeExternalContract({
  definition: checkoutAuthorization,
  request: Effect.fn(function* () {
    const { releaseVersion } = yield* PaymentProvider;
    yield* Effect.promise(() =>
      env.PINNED_PROVIDER.put(
        `provider/authorization/${releaseVersion}/${crypto.randomUUID()}`,
        '',
      ),
    );
    return 39 + releaseVersion;
  }),
  continuation: recordCheckoutAuthorization,
});
