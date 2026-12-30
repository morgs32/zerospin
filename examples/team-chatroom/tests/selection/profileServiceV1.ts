import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';

import { memberProfilePublisherV1 } from './memberProfilePublisherV1.ts';
import { profile } from './profileV1.ts';
import { saveProfile } from './saveProfileV1.ts';

export const users = sdk.defineService({ name: 'users' });
export const profileService = server.makeService({
  definition: users,
  version: 1,
  models: { profile },
  contracts: { saveProfile },
  actors: {
    memberProfilePublisher: memberProfilePublisherV1,
  },
});
