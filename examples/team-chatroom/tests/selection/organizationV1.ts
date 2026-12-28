import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';

import { exposed } from './exposedProfileV1.ts';
import { users } from './profileServiceV1.ts';

export const organization = server.makeAggregate({
  definition: sdk.defineAggregate({ name: 'organization' }),
  version: 1,
  actors: {
    system: server.makeActor({
      definition: server.defineAggregateActor({ name: 'system' }),
      version: 1,
      db: sdk.makeQueryDbVersion({ models: {} }),
      selections: {},
    }),
  },
  imports: {
    profile: sdk.importServiceSelection({
      service: users,
      serviceVersion: 1,
      actorName: 'memberProfiles',
      actorVersion: 1,
      namespace: 'members',
      model: exposed,
    }),
  },
});
