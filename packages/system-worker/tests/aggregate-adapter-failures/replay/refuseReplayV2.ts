import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { refuseReplayV1 } from './refuseReplayV1.ts';

// Emulate a declaration from untyped code that omitted the required adapter.
const upgradeWithoutDown = new Proxy(upgradeContract, {
  apply(upgrade, receiver, [input]) {
    Reflect.deleteProperty(input, 'down');
    return Reflect.apply(upgrade, receiver, [input]);
  },
});

export const refuseReplayV2 = upgradeWithoutDown({
  from: refuseReplayV1,
  version: 2,
  payload: { note: primitives.text({ nullable: true }) },
  up: ({ payload }) => ({ ...payload, note: null }),
  down: ({ payload }) => ({ phase: payload.phase }),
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
