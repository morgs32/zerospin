import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';

import { transferRepository } from './transferRepository.ts';

export const aggregateTransferV1 = makeContract({
  definition: defineAggregateContract('transfer'),
  ...transferRepository,
});
