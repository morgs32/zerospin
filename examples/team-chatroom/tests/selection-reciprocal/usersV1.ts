import { makeService } from '@zerospin/sdk/server';

import { usersService } from '../selection/mutualDefinitions.ts';
import { profile } from '../selection/profileV1.ts';
import { saveProfile } from '../selection/saveProfileV1.ts';

import {
  directorySubscriptions,
  memberProfilePublisherV1,
} from './memberProfilePublisherV1.ts';

export const usersV1 = makeService({
  definition: usersService,
  version: 1,
  models: { profile },
  contracts: { saveProfile },
  actors: { memberProfilePublisher: memberProfilePublisherV1 },
  subscriptions: directorySubscriptions,
});
