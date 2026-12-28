import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';

import { memberProfiles } from './memberProfilesV1.ts';
import { profileSystemActorV1 } from './profileSystemActorV1.ts';
import { profile } from './profileV1.ts';

export const users = sdk.defineService({ name: 'users' });
export const profileService = server.makeService({
  definition: users,
  version: 1,
  models: { profile },
  actors: { memberProfiles, system: profileSystemActorV1 },
});
