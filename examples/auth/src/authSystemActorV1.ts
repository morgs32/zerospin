import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';

import { accountV1 } from './accountV1.ts';
import { createSessionV1 } from './createSessionV1.ts';
import { registerUserV1 } from './registerUserV1.ts';
import { revokeSessionV1 } from './revokeSessionV1.ts';
import { sessionV1 } from './sessionV1.ts';
import { userV1 } from './userV1.ts';
import { verifyEmailV1 } from './verifyEmailV1.ts';

const db = sdk.makeQueryDbVersion({
  models: { user: userV1, account: accountV1, session: sessionV1 },
});

export const authSystemActorV1 = server.makeActor({
  definition: server.defineServiceActor({ name: 'system' }),
  version: 1,
  db,
  selections: {
    user: db.findMany(userV1),
    account: db.findMany(accountV1),
    session: db.findMany(sessionV1),
  },
  contracts: {
    registerUser: registerUserV1,
    verifyEmail: verifyEmailV1,
    createSession: createSessionV1,
    revokeSession: revokeSessionV1,
  },
});
