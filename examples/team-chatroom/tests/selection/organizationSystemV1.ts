import { makeQueryDbVersion } from '@zerospin/sdk';
import { defineAggregateActor, makeActor } from '@zerospin/sdk/server';

import { localMessageV1 } from './localMessageV1.ts';

const db = makeQueryDbVersion({ models: { message: localMessageV1 } });
export const organizationSystemV1 = makeActor({
  definition: defineAggregateActor({ name: 'system' }),
  version: 1,
  db,
  selections: { message: db.findMany(localMessageV1) },
});
