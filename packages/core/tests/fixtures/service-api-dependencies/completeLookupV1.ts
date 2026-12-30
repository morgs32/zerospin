import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContinuation } from '@zerospin/core/contracts/make/makeContinuation';
import { Effect } from 'effect';

import { lookupUsernameDefinition } from './lookupUsernameDefinition.ts';

export const completeLookupV1 = makeContinuation({
  definition: defineServiceContract('completeLookup'),
  version: 1,
  continues: lookupUsernameDefinition,
  models: {},
  operations: {},
  program: () => Effect.void,
});
