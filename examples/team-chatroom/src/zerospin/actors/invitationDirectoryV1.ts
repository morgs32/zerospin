import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';

import { invitationDirectoryModels } from '../models/invitationDirectoryModels.ts';
import { teamInvitationV1 } from '../models/teamInvitationV1.ts';

const db = sdk.makeQueryDbVersion({
  models: { teamInvitation: teamInvitationV1 },
});

export const invitationDirectoryV1 = server.makeActor({
  definition: server.defineAggregateActor({ name: 'invitationDirectory' }),
  version: 1,
  db,
  exposedModels: invitationDirectoryModels,
  selections: { teamInvitation: db.findMany(teamInvitationV1) },
});
