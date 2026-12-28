import { importServiceSelection } from '@zerospin/sdk';
import { upgradeAggregate } from '@zerospin/sdk/server';

import { exposed } from './exposedProfileV1.ts';
import { organization } from './organizationV1.ts';
import { users } from './profileServiceV1.ts';

export const organizationV2 = upgradeAggregate({
  branchFrom: organization,
  version: 2,
  imports: {
    profile: importServiceSelection({
      service: users,
      serviceVersion: 2,
      actorName: 'memberProfiles',
      actorVersion: 1,
      namespace: 'newMembers',
      model: exposed,
    }),
  },
});
