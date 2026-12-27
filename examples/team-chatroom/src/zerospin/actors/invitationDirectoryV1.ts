import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';

import { publishedInvitationV1 } from '../models/publishedInvitationV1.ts';
import { teamInvitationV1 } from '../models/teamInvitationV1.ts';
import { users } from '../users.ts';

const db = sdk.makeQueryDbVersion({
  models: { teamInvitation: teamInvitationV1 },
});

export const invitationDirectoryV1 = server.makeActor({
  definition: server.defineAggregateActor({ name: 'invitationDirectory' }),
  version: 1,
  db,
  publishTo: {
    service: users,
    version: 1,
    exposedModels: { teamInvitation: publishedInvitationV1 },
  },
  selections: { teamInvitation: db.findMany(teamInvitationV1) },
});
