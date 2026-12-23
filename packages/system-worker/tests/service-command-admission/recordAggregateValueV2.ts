import { upgradeAggregateContractRelease } from '@zerospin/core/contracts/make/upgradeAggregateContractRelease';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { recordAggregateValueV1 } from './recordAggregateValueV1.ts';

export const recordAggregateValueV2 = upgradeAggregateContractRelease(
  recordAggregateValueV1,
  {
    version: 2,
    payload: { value: primitives.text() },
    up: ({ payload }) => Effect.succeed({ value: String(payload.value) }),
  },
);
