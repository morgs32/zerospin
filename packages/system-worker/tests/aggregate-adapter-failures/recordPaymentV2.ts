import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { stableOlderRelease } from './checkoutV1.ts';

export const recordPaymentV2 = upgradeContract({
  from: stableOlderRelease.contracts.recordPayment,
  version: 2,
  payload: { decision: null, providerDecision: primitives.text() },
  up: Effect.fn(function* ({ payload }) {
    return {
      paymentId: payload.paymentId,
      providerDecision: payload.decision,
    };
  }),
  down: Effect.fn(function* ({ payload }) {
    return {
      paymentId: payload.paymentId,
      decision: 'adapted-' + payload.providerDecision,
    };
  }),
  program: Effect.fn(function* ({ payload, operations }) {
    yield* operations.create({
      resourceId: payload.paymentId,
      attributes: { decision: payload.providerDecision },
    });
    yield* operations.reserve({
      payload: { reservationId: 'rsv_pinned_payment', expiresAt: 60_000 },
    });
  }),
});
