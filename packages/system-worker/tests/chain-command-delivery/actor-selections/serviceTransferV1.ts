import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';

import { transferRepository } from './transferRepository.ts';

export const serviceTransferV1 = makeContract({
  definition: defineServiceContract('transfer'),
  ...transferRepository,
});
