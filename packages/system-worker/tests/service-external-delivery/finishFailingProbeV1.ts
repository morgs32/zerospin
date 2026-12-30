import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContinuation } from '@zerospin/core/contracts/make/makeContinuation';

import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { failingProbeDefinition } from './failingProbeDefinitionV1.ts';

export const finishFailingProbeV1 = makeContinuation({
  definition: defineServiceContract('finishFailingProbe'),
  version: 1,
  continues: failingProbeDefinition,
  models: {},
  operations: {
    create: reservationV1.operations.create,
    update: reservationV1.operations.update,
  },
  program: ({ payload, outcome, operations }) => {
    const resourceId = payload.reservationId;
    if (outcome._tag === 'Failure') {
      return operations.create({ resourceId, attributes: { expiresAt: 999 } });
    }
    // The provider found a reservation missing from this release's models.
    return operations.update({ resourceId, attributes: { expiresAt: 1 } });
  },
});
