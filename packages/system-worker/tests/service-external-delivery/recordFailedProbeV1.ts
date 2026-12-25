import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { reservationV1 } from '../declarations/models/reservationV1.ts';

export const recordFailedProbeV1 = makeContract({
  definition: defineServiceContract('recordFailedProbe'),
  version: 1,
  payload: { reservationId: primitives.id({ abbreviation: 'rsv' }) },
  operations: { create: reservationV1.operations.create },
  program: Effect.fn('recordFailedProbe')(function* (props) {
    const { payload, operations } = props;
    yield* operations.create({
      resourceId: payload.reservationId,
      attributes: { expiresAt: 999 },
    });
  }),
});
