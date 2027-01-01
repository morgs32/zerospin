import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContinuation } from '@zerospin/core/contracts/make/makeContinuation';
import * as Effect from 'effect/Effect';

import { ExternalProbe } from '../../../../tests/support/controlledExternalProbe.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { probeReservationWorkDefinitionV2 } from './probeReservationWorkDefinitionV2.ts';

export const completePinnedProbeV1 = makeContinuation({
  definition: defineServiceContract('completePinnedProbe'),
  version: 1,
  continues: probeReservationWorkDefinitionV2,
  models: {},
  operations: { create: reservationV1.operations.create },
  program: Effect.fn(function* ({ payload, outcome, operations }) {
    const { version } = yield* ExternalProbe;
    return yield* operations.create({
      resourceId: payload.reservationId,
      attributes: {
        expiresAt: outcome._tag === 'Success' ? version * 100 : 0,
      },
    });
  }),
});
