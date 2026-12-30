import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import * as Effect from 'effect/Effect';

import { completeLookupV1 } from './completeLookupV1.ts';
import { lookupUsernameDefinition } from './lookupUsernameDefinition.ts';
import { usersV1 } from './usersV1.ts';

export const lookupUsernameWithMissingMethodV1 = makeExternalContract({
  definition: lookupUsernameDefinition,
  serviceApis: {
    users: {
      release: usersV1,
      // @ts-expect-error Users v1 only declares findUsername.
      methods: ['findEmail'],
    },
  },
  request: () => Effect.succeed(''),
  continuation: completeLookupV1,
});
