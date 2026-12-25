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
  program: ({ failures }) =>
    failures.refused.make({ message: 'Program refused replay' }),
});
