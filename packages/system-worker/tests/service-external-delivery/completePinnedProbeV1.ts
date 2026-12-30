import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContinuation } from '@zerospin/core/contracts/make/makeContinuation';

import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { probeReservationWorkDefinitionV2 } from './probeReservationWorkDefinitionV2.ts';

export const completePinnedProbeV1 = makeContinuation({
  definition: defineServiceContract('completePinnedProbe'),
  version: 1,
  continues: probeReservationWorkDefinitionV2,
  models: {},
  operations: { create: reservationV1.operations.create },
  program: ({ payload, outcome, operations }) =>
    operations.create({
      resourceId: payload.reservationId,
      attributes: {
        expiresAt:
          outcome._tag === 'Success' ? outcome.success.providerVersion : 0,
      },
    }),
});
