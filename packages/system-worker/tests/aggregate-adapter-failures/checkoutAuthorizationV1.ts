import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import { checkoutAuthorization } from './checkoutAuthorizationDefinitionV1.ts';
import { recordCheckoutAuthorization } from './recordCheckoutAuthorizationV1.ts';

export const checkoutAuthorizationV1 = makeExternalContract({
  definition: checkoutAuthorization,
  request: Effect.fn(function* () {
    yield* Effect.promise(() =>
      env.PINNED_PROVIDER.put(
        'provider/authorization/' + crypto.randomUUID(),
        '',
      ),
    );
    return 40;
  }),
  continuation: recordCheckoutAuthorization,
});
