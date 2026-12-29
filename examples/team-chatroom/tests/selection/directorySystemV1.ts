import { makeQueryDbVersion } from '@zerospin/sdk';
import { defineServiceActor, makeActor } from '@zerospin/sdk/server';

import { readInvitation, teamInvitation } from './readInvitationV1.ts';

const db = makeQueryDbVersion({
  models: { directory_teamInvitation: teamInvitation },
});
export const directorySystem = makeActor({
  definition: defineServiceActor({ name: 'system' }),
  version: 1,
  db,
  selections: { directory_teamInvitation: db.findMany(teamInvitation) },
  contracts: { readInvitation },
});
