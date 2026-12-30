import { defineServiceExternalContract } from '@zerospin/core/contracts/defineServiceExternalContract';
import * as Schema from 'effect/Schema';

export const lookupUsernameDefinition = defineServiceExternalContract({
  name: 'lookupUsername',
  version: 1,
  payload: {},
  response: Schema.String,
});
