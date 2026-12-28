import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/sdk/server';

import { system as chatroom } from '../system.ts';

import { searchV1 } from './searchV1.ts';

export const system = makeSystem({
  ...chatroom,
  services: { ...chatroom.services, search: { releases: { 1: searchV1 } } },
});

// oxlint-disable-next-line import/no-default-export -- Workerd loads the fixture config.
export default makeConfig({ system });
