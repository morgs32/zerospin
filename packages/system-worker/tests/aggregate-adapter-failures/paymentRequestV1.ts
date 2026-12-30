import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import type { IInferCommandPayload } from '@zerospin/core/models/types';
import { makeZerospinError } from '@zerospin/error';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import { PaymentProvider } from './paymentLayer.ts';
import { paymentRequest } from './paymentRequestDefinitionV1.ts';
import { recordPayment } from './recordPaymentV1.ts';

export const paymentRequestV1 = makeExternalContract({
  definition: paymentRequest,
  request: Effect.fn(function* (props: {
    payload: IInferCommandPayload<typeof paymentRequest.payload>;
  }) {
    const { payload } = props;
    if (!('ZEROSPIN_OWNER_RELEASE' in env)) {
      return yield* makeZerospinError(
        'payment-provider-requires-owner-release',
      );
    }
    const { releaseVersion } = yield* PaymentProvider;
    if (releaseVersion !== 2) {
      yield* Effect.die(new Error('Expected the checkout@2 provider Layer'));
    }
    yield* Effect.promise(() =>
      env.PINNED_PROVIDER.put('provider/' + crypto.randomUUID(), ''),
    );
    if (payload.paymentId === 'pay_review') {
      return yield* makeZerospinError('payment-provider-unavailable');
    }
    return 'declined' as const;
  }),
  continuation: recordPayment,
});
