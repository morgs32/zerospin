import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';

import { memberProfiles } from './memberProfilesV1.ts';
import { profile } from './profileV1.ts';
import { saveProfile } from './saveProfileV1.ts';

export const users = sdk.defineService({ name: 'users' });
const db = sdk.makeQueryDbVersion({ models: { profile } });
export const profileService = server.makeService({
  definition: users,
  version: 1,
  models: { profile },
  actors: {
    memberProfiles,
    system: server.makeActor({
      definition: server.defineServiceActor({ name: 'system' }),
      version: 1,
      db,
      selections: { profile: db.findMany(profile) },
      contracts: { saveProfile },
    }),
  },
});
