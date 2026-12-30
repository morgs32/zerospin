import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';

import { transferOwnership } from './transferRepository.ts';

export const aggregateTransferOwnershipV1 = makeContract({
  definition: defineAggregateContract('transferOwnership'),
  ...transferOwnership,
});
