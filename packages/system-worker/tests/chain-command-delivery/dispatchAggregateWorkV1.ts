import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';

import { dispatchWork } from './dispatchWork.ts';

export const dispatchAggregateWorkV1 = makeContract({
  definition: defineAggregateContract('dispatchWork'),
  version: 1,
  ...dispatchWork,
});
