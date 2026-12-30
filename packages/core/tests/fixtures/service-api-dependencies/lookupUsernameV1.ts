import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';

import { completeLookupV1 } from './completeLookupV1.ts';
import { lookupUsernameDefinition } from './lookupUsernameDefinition.ts';
import { usersV1 } from './usersV1.ts';

export const lookupUsernameV1 = makeExternalContract({
  definition: lookupUsernameDefinition,
  serviceApis: { directory: { release: usersV1, methods: ['findUsername'] } },
  request: ({ serviceApis }) => serviceApis.directory.findUsername('MORGAN'),
  continuation: completeLookupV1,
});
