import { makeQueryDbVersion } from '@zerospin/sdk';
import { defineServiceActor, makeActor } from '@zerospin/sdk/server';

import { teamInvitation } from './directoryImports.ts';
import { readInvitation } from './readInvitationV1.ts';

const db = makeQueryDbVersion({ models: { teamInvitation } });
export const directorySystem = makeActor({
  definition: defineServiceActor({ name: 'system' }),
  version: 1,
  db,
  selections: { teamInvitation: db.findMany(teamInvitation) },
  contracts: { readInvitation },
});
