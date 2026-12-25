import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import * as Effect from 'effect/Effect';

import { authorIdentity } from './authorIdentity.ts';

export const recordAuthorV1 = makeContract({
  definition: defineServiceContract('recordAuthor'),
  version: 1,
  payload: { authorId: authorIdentity.userId },
  program: () => Effect.void,
});
