import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContinuation } from '@zerospin/core/contracts/make/makeContinuation';

import { createUserV1 } from './createUserV1.ts';
import { reservationSettlementV1 } from './reservationSettlementV1.ts';

export const finishReservedUserV1 = makeContinuation({
  definition: defineServiceContract('finishReservedUser'),
  version: 1,
  continues: createUserV1,
  models: {},
  operations: { create: reservationSettlementV1.operations.create },
  program: ({ commandId, payload, outcome, operations }) =>
    operations.create({
      resourceId: `rst_command_${payload.aggregateId}`,
      attributes: {
        commandId,
        value:
          outcome._tag === 'Success'
            ? `${payload.username}:${outcome.success}`
            : outcome._tag,
      },
    }),
});
