import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { reservationV1 as reservation } from '../declarations/models/reservationV1.ts';

export const reservationEvaluations: string[] = [];

export const createReservationV1 = makeServiceContractRelease(
  defineServiceContract('createReservation'),
  {
    version: 1,
    payload: {
      reservationId: primitives.id({ abbreviation: 'rsv' }),
      expiresAt: primitives.integer(),
    },
    operations: { createReservation: reservation.operations.create },
    program: Effect.fn(function* ({ payload, operations }) {
      reservationEvaluations.push(payload.reservationId);
      yield* operations.createReservation({
        resourceId: payload.reservationId,
        attributes: { expiresAt: payload.expiresAt },
      });
    }),
  },
);
