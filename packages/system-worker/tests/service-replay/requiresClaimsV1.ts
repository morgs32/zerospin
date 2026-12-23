import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';
import * as Schema from 'effect/Schema';

export const requiresClaimsV1 = makeServiceContractRelease(
  defineServiceContract('requiresClaims'),
  {
    version: 1,
    payload: {},
    claims: Schema.Struct({ userId: Schema.String }),
  },
);
