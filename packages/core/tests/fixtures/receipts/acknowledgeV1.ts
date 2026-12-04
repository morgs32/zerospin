import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';

export const acknowledgeV1 = makeServiceContractRelease(
  defineServiceContract('acknowledge'),
  {
    version: 1,
    payload: {},
  },
);
