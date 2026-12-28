import { defineService } from '@zerospin/sdk';
import { makeService } from '@zerospin/sdk/server';

import { system as chatroom } from '../system.ts';

export const searchV1 = makeService({
  definition: defineService({ name: 'search' }),
  version: 1,
  models: {},
  imports: {
    teamInvitation: chatroom.services.users.releases[1].models.teamInvitation,
  },
});
