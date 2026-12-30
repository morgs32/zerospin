import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContinuation } from '@zerospin/core/contracts/make/makeContinuation';

import { probeAggregateReservationWorkDefinitionV1 } from './probeAggregateReservationWorkDefinitionV1.ts';
import { probe } from './probeV1.ts';

export const recordAggregateProbeV1 = makeContinuation({
  definition: defineAggregateContract('recordAggregateProbe'),
  version: 1,
  continues: probeAggregateReservationWorkDefinitionV1,
  models: {},
  operations: {
    create: probe.operations.create,
    update: probe.operations.update,
  },
  program: ({ payload, outcome, operations }) => {
    const observation = {
      resourceId: `prb_${payload.reservationId}` as const,
      attributes: {
        observation:
          outcome._tag === 'Success' ? 'completed' : outcome.failure.code,
      },
    };
    return payload.reservationId === 'rsv_refused'
      ? operations.update(observation)
      : operations.create(observation);
  },
});
