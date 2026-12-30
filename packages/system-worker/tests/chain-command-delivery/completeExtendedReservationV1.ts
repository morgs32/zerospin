import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContinuation } from '@zerospin/core/contracts/make/makeContinuation';

import { confirmationV1 } from './confirmationV1.ts';
import { confirmReservation } from './confirmReservationV1.ts';

export const completeExtendedReservation = makeContinuation({
  definition: defineServiceContract('completeExtendedReservation'),
  version: 1,
  continues: confirmReservation,
  models: {},
  operations: { create: confirmationV1.operations.create },
  program: ({ commandId, payload, outcome, operations }) =>
    operations.create({
      resourceId: `cnf_${payload.reservationId}`,
      attributes: {
        expiresAt: outcome._tag === 'Success' ? outcome.success + 1 : 0,
        commandId,
      },
    }),
});
