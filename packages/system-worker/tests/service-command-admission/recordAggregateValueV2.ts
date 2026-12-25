import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { recordAggregateValueV1 } from './recordAggregateValueV1.ts';

export const recordAggregateValueV2 = upgradeContract({
  from: recordAggregateValueV1,
  version: 2,
  payload: { value: primitives.text() },
  up: ({ payload }) => Effect.succeed({ value: String(payload.value) }),
});
