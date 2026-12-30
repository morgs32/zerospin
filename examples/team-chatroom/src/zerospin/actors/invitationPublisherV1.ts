import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';

import { teamInvitationV1 } from '../models/teamInvitationV1.ts';

const db = sdk.makeQueryDbVersion({
  models: { teamInvitation: teamInvitationV1 },
});

export const invitationPublisherV1 = server.makeActor({
  definition: server.defineAggregateActor({ name: 'invitationPublisher' }),
  version: 1,
  subscribable: true,
  db,
  exposedModels: { teamInvitation: teamInvitationV1 },
  selections: { teamInvitation: db.findMany(teamInvitationV1) },
});
