import { makeQueryDbVersion } from '@zerospin/sdk';
import { defineServiceActor, makeActor } from '@zerospin/sdk/server';

import { profile } from './profileV1.ts';
import { saveProfile } from './saveProfileV1.ts';

const db = makeQueryDbVersion({ models: { profile } });
export const profileSystemActorV1 = makeActor({
  definition: defineServiceActor({ name: 'system' }),
  version: 1,
  db,
  selections: { profile: db.findMany(profile) },
  contracts: { saveProfile },
});
