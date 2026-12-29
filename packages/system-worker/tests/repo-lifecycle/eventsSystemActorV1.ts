import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';

import { approvedEventV1 } from './approvedEventV1.ts';
import { approveEventV1 } from './approveEventV1.ts';

const db = makeQueryDbVersion({ models: { approvedEvent: approvedEventV1 } });

export const eventsSystemActorV1 = makeActor({
  definition: defineServiceActor({ name: 'system' }),
  version: 1,
  db,
  selections: { approvedEvent: db.findMany(approvedEventV1) },
  contracts: { approveEvent: approveEventV1 },
});
