import { defineServiceExternalContract } from '@zerospin/core/contracts/defineServiceExternalContract';
import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import * as Schema from 'effect/Schema';

import { completeLookupV1 } from './completeLookupV1.ts';
import { usersV1 } from './usersV1.ts';

export const lookupUsernameDefinition = defineServiceExternalContract({
  name: 'lookupUsername',
  version: 1,
  payload: {},
  response: Schema.String,
});
export const lookupUsernameV1 = makeExternalContract({
  definition: lookupUsernameDefinition,
  serviceApis: { directory: { release: usersV1, methods: ['findUsername'] } },
  request: ({ serviceApis }) => serviceApis.directory.findUsername('MORGAN'),
  onSuccess: { contract: completeLookupV1, payload: () => ({}) },
  onFailure: { contract: completeLookupV1, payload: () => ({}) },
});
