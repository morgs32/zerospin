import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import * as Effect from 'effect/Effect';

import { refuseReplayV1 } from './refuseReplayV1.ts';

export const refuseReplayV2 = upgradeContract({
  from: refuseReplayV1,
  version: 2,
  guard: ({ payload, failures }) =>
    payload.phase === 'guard'
      ? failures.refused.make({ message: 'Guard refused replay' })
      : Effect.void,
  program: Effect.fn(function* ({ failures, operations, payload }) {
    if (payload.phase === 'program') {
      return yield* failures.refused.make({
        message: 'Program refused replay',
      });
    }
    yield* operations.record({
      resourceId: 'rpl_review',
      attributes: { observation: payload.phase },
    });
  }),
});
