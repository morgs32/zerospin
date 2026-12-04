import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';

export const completeLookupV1 = makeServiceContractRelease(
  defineServiceContract('completeLookup'),
  { version: 1, payload: {} },
);
