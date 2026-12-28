import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { defineService } from '@zerospin/sdk';
import { makeService, makeSystem } from '@zerospin/sdk/server';

import { system as chatroom } from '../system.ts';

export const search = makeService({
  definition: defineService({ name: 'search' }),
  version: 1,
  models: {},
  imports: {
    teamInvitation: chatroom.services.users.releases[1].models.teamInvitation,
  },
});
export const system = makeSystem({
  ...chatroom,
  services: { ...chatroom.services, search: { releases: { 1: search } } },
});

// oxlint-disable-next-line import/no-default-export -- Workerd loads the fixture config.
export default makeConfig({ system });
