import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import type { IInferCommandPayload } from '@zerospin/core/models/types';
import { makeZerospinError } from '@zerospin/error';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import { PaymentProvider } from './paymentLayer.ts';
import { paymentRequest } from './paymentRequestDefinitionV1.ts';
import { recordPaymentV2 } from './recordPaymentV2.ts';
import { reviewPayment } from './reviewPaymentV1.ts';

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
    if (
      payload.paymentId === 'pay_review' ||
      payload.paymentId === 'pay_review_mapper_failure'
    ) {
      return yield* makeZerospinError('payment-provider-unavailable');
    }
    return 'declined' as const;
  }),
  onSuccess: {
    contract: recordPaymentV2,
    payload: ({ payload, response }) => {
      if (payload.paymentId === 'pay_mapper_failure') {
        throw new Error('Payment continuation mapper threw');
      }
      return { paymentId: payload.paymentId, providerDecision: response };
    },
  },
  onFailure: {
    contract: reviewPayment,
    payload: ({ payload, failure }) => {
      if (payload.paymentId === 'pay_review_mapper_failure') {
        throw new Error('Review continuation mapper threw');
      }
      return { paymentId: payload.paymentId, reason: failure.code };
    },
  },
});
