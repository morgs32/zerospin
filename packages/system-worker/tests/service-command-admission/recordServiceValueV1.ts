import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';
import { primitives } from '@zerospin/shapes';

export const recordServiceValueV1 = makeServiceContractRelease(
  defineServiceContract('recordValue'),
  { version: 1, payload: { value: primitives.integer() } },
);
