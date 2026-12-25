import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';

import { editRepository } from './editRepository.ts';

export const serviceEditV1 = makeContract({
  definition: defineServiceContract('edit'),
  ...editRepository,
});
