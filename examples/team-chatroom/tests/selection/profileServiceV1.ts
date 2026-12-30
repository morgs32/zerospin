import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';

import { memberProfilePublisherV1 } from './memberProfilePublisherV1.ts';
import { profileSystemActorV1 } from './profileSystemActorV1.ts';
import { profile } from './profileV1.ts';

export const users = sdk.defineService({ name: 'users' });
export const profileService = server.makeService({
  definition: users,
  version: 1,
  models: { profile },
  actors: {
    memberProfilePublisher: memberProfilePublisherV1,
    system: profileSystemActorV1,
  },
});
