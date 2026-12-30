import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContinuation } from '@zerospin/core/contracts/make/makeContinuation';

import { probeAggregateReservationWorkDefinitionV2 } from './probeAggregateReservationWorkDefinitionV2.ts';
import { probe } from './probeV1.ts';

export const recordVersionedAggregateProbeV1 = makeContinuation({
  definition: defineAggregateContract('recordVersionedAggregateProbe'),
  version: 1,
  continues: probeAggregateReservationWorkDefinitionV2,
  models: {},
  operations: { create: probe.operations.create },
  program: ({ payload, outcome, operations }) =>
    operations.create({
      resourceId: `prb_${payload.reservationId}`,
      attributes: {
        observation:
          outcome._tag === 'Success'
            ? `provider ${outcome.success.providerVersion}`
            : outcome.failure.code,
      },
    }),
});
