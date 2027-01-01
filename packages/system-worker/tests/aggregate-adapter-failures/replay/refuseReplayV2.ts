import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { refuseReplayV1 } from './refuseReplayV1.ts';

// @ts-expect-error The replay fixture exercises an untyped upgrade without its required down adapter.
export const refuseReplayV2 = upgradeContract({
  from: refuseReplayV1,
  version: 2,
  payload: { note: primitives.text({ nullable: true }) },
  up: ({ payload }) => ({ ...payload, note: null }),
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
