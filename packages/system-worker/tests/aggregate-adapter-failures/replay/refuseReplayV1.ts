import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { ContractError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';

import { replayProbeV1 } from './replayProbeV1.ts';

export const refuseReplayV1 = makeContract({
  definition: defineAggregateContract('refuseReplay'),
  version: 1,
  payload: { phase: primitives.text() },
  failures: { refused: ContractError.schema({ code: 'replay-refused' }) },
  operations: { record: replayProbeV1.operations.create },
  program: ({ operations, payload }) =>
    operations.record({
      resourceId: 'rpl_review',
      attributes: { observation: payload.phase },
    }),
});
