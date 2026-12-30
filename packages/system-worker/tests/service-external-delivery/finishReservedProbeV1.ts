import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContinuation } from '@zerospin/core/contracts/make/makeContinuation';

import { probeReservedUserDefinitionV1 } from './probeReservedUserDefinitionV1.ts';
import { reservationSettlementV1 } from './reservationSettlementV1.ts';

export const finishReservedProbeV1 = makeContinuation({
  definition: defineServiceContract('finishReservedProbe'),
  version: 1,
  continues: probeReservedUserDefinitionV1,
  models: {},
  operations: { create: reservationSettlementV1.operations.create },
  program: ({ commandId, payload, outcome, operations }) =>
    operations.create({
      resourceId: `rst_external_${payload.reservationId}`,
      attributes: {
        commandId,
        value:
          outcome._tag === 'Success'
            ? String(outcome.success + 1)
            : outcome.failure.code,
      },
    }),
});
