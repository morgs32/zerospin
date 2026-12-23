import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';

import { dispatchWork } from './dispatchWork.ts';

export const dispatchAggregateWorkV1 = makeAggregateContractRelease(
  defineAggregateContract('dispatchWork'),
  { version: 1, ...dispatchWork },
);
