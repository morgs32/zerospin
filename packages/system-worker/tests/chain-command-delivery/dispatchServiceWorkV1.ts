import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';

import { dispatchWork } from './dispatchWork.ts';

export const dispatchServiceWorkV1 = makeContract({
  definition: defineServiceContract('dispatchWork'),
  version: 1,
  ...dispatchWork,
});
