import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';

import { authentication } from './authentication.ts';
import { sendMessageV1 } from './sendMessageV1.ts';

export const inboxMemberV1 = makeActor({
  definition: defineServiceActor({ name: 'member' }),
  version: 1,
  db: makeQueryDbVersion({ models: {} }),
  selections: {},
  authentication,
  contracts: { sendMessage: sendMessageV1 },
});
