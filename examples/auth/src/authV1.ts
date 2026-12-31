import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';

import { accountV1 } from './accountV1.ts';
import { authSystemActorV1 } from './authSystemActorV1.ts';
import { sessionV1 } from './sessionV1.ts';
import { userV1 } from './userV1.ts';

export const authV1 = server.makeService({
  definition: sdk.defineService({ name: 'auth' }),
  version: 1,
  models: { user: userV1, account: accountV1, session: sessionV1 },
  actors: { system: authSystemActorV1 },
});
