import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import * as server from '@zerospin/sdk/server';
import * as Schema from 'effect/Schema';

import { organization } from './selection/organizationV1.ts';
import { profileService } from './selection/profileServiceV1.ts';

export const profileSystem = server.makeSystem({
  name: 'chatroom',
  aggregates: { organization: { releases: { 1: organization } } },
  services: { users: { releases: { 1: profileService } } },
});
export const profileSpec = Schema.decodeUnknownSync(SystemSpecSchema)(
  server.makeSystemSpec({ system: profileSystem }),
  { onExcessProperty: 'error' },
);
