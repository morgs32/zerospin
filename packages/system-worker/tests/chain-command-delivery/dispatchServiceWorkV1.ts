import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';

import { dispatchWork } from './dispatchWork.ts';

export const dispatchServiceWorkV1 = makeServiceContractRelease(
  defineServiceContract('dispatchWork'),
  { version: 1, ...dispatchWork },
);
