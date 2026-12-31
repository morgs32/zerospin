import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';

import { authentication } from './authentication.ts';
import { inboxMessageV1 } from './inboxMessageV1.ts';
import { sendMessageV1 } from './sendMessageV1.ts';

const db = makeQueryDbVersion({ models: { inboxMessage: inboxMessageV1 } });

export const inboxMemberV1 = makeActor({
  definition: defineServiceActor({ name: 'member' }),
  version: 1,
  db,
  selections: { inboxMessage: db.findMany(inboxMessageV1) },
  authentication,
  contracts: { sendMessage: sendMessageV1 },
});
