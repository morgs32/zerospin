import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';

import { transferOwnership } from './transferRepository.ts';

export const serviceTransferOwnershipV1 = makeContract({
  definition: defineServiceContract('transferOwnership'),
  ...transferOwnership,
});
