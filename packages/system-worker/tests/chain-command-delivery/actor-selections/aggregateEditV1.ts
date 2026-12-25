import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';

import { editRepository } from './editRepository.ts';

export const aggregateEditV1 = makeContract({
  definition: defineAggregateContract('edit'),
  ...editRepository,
});
