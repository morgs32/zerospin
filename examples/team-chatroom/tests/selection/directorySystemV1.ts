import { makeQueryDbVersion } from '@zerospin/sdk';
import { defineServiceActor, makeActor } from '@zerospin/sdk/server';

// oxlint-disable-next-line eslint/no-restricted-imports -- Read the selected Team invitation declaration.
import { teamInvitationV1 } from '../../src/zerospin/models/teamInvitationV1.ts';

import { readInvitation } from './readInvitationV1.ts';

const db = makeQueryDbVersion({
  models: { teamInvitation: teamInvitationV1 },
});
export const directorySystem = makeActor({
  definition: defineServiceActor({ name: 'system' }),
  version: 1,
  db,
  selections: { teamInvitation: db.findMany(teamInvitationV1) },
  contracts: { readInvitation },
});
