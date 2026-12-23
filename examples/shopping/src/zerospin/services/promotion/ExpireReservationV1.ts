import * as sdk from '@zerospin/sdk/browser';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';

import { promotionReservation } from './models/promotionReservation/promotionReservation';
import { promotionReservationV1 } from './models/promotionReservation/PromotionReservationV1';

export const expireReservationV1 = sdk.makeServiceAgentContractRelease(
  sdk.defineServiceContract('expireReservation'),
  {
    version: 1,
    resource: promotionReservation,
    failures: {
      notReleasable: sdk.ContractError.schema({
        code: 'promotion-reservation-not-releasable',
      }),
    },
    models: {
      promotionReservation: {
        model: promotionReservationV1,
        fields: ['status', 'purchaseId', 'expiresAt'],
      },
    },
    operations: { updateReservation: promotionReservationV1.operations.update },
    program: Effect.fn('expireReservationV1.program')(function* ({
      payload,
      db,
      failures,
      operations,
    }) {
      const reservation = yield* db.findFirst(promotionReservationV1, {
        where: { id: { eq: payload.resourceId } },
      });
      const now = yield* Clock.currentTimeMillis;
      if (
        !reservation ||
        reservation.status !== 'reserved' ||
        reservation.purchaseId !== null ||
        reservation.expiresAt !== payload.dueAt ||
        payload.dueAt > now
      ) {
        return yield* failures.notReleasable.make({
          message:
            'The uncommitted reservation must be due at its expected expiry.',
        });
      }
      yield* operations.updateReservation({
        resourceId: reservation.id,
        attributes: { status: 'released' },
      });
    }),
  },
);
