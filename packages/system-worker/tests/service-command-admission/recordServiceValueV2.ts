import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { recordServiceValueV1 } from './recordServiceValueV1.ts';

export const recordServiceValueV2 = upgradeContract({
  from: recordServiceValueV1,
  version: 2,
  payload: { value: primitives.text() },
  up: ({ payload }) => Effect.succeed({ value: String(payload.value) }),
});
