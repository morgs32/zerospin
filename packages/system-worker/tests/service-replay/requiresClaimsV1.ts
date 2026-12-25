import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import * as Schema from 'effect/Schema';

export const requiresClaimsV1 = makeContract({
  definition: defineServiceContract('requiresClaims'),
  version: 1,
  payload: {},
  claims: Schema.Struct({ userId: Schema.String }),
});
