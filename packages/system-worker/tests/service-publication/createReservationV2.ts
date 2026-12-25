import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { createReservationV1 } from './createReservationV1.ts';

export const createReservationV2 = upgradeContract({
  from: createReservationV1,
  version: 2,
  result: Schema.String,
  payload: {},
  operations: { createReservation: reservationV1.operations.create },
  program: Effect.fn(function* ({ payload, operations }) {
    yield* operations.createReservation({
      resourceId: payload.reservationId,
      attributes: { expiresAt: payload.expiresAt },
    });
    return 'evaluated-by-v2';
  }),
});
