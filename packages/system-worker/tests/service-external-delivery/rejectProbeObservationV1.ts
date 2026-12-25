import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { ContractError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

export const rejectProbeObservation = makeContract({
  definition: defineServiceContract('rejectProbeObservation'),
  version: 1,
  payload: { reservationId: primitives.id({ abbreviation: 'rsv' }) },
  failures: {
    rejected: ContractError.schema({ code: 'fixture-continuation-failed' }),
  },
  program: ({ failures }) =>
    Effect.fail(
      failures.rejected.make({ message: 'fixture continuation failed' }),
    ),
});
