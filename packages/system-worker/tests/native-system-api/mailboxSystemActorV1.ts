import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { appendV1 } from './appendV1.ts';
import { initializeV1 } from './initializeV1.ts';
import { mailboxModelV1 } from './mailboxModelV1.ts';

const db = makeQueryDbVersion({ models: { mailbox: mailboxModelV1 } });
export const mailboxSystemActorV1 = makeActor({
  definition: defineAggregateActor({ name: 'system' }),
  version: 1,
  db,
  selections: { mailbox: db.findMany(db.models.mailbox) },
  contracts: { initialize: initializeV1, append: appendV1 },
});
