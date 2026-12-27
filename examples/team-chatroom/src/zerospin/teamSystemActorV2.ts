import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';

import { applyInvitationActionV1 } from './contracts/applyInvitationActionV1.ts';
import { removeTeamMemberV2 } from './contracts/removeTeamMemberV2.ts';
import { setTeamAdminV1 } from './contracts/setTeamAdminV1.ts';
import { membershipV1 } from './models/membershipV1.ts';
import { messageAttachmentV1 } from './models/messageAttachmentV1.ts';
import { messageV1 } from './models/messageV1.ts';
import { teamAdminV1 } from './models/teamAdminV1.ts';
import { teamInvitationV1 } from './models/teamInvitationV1.ts';
import { teamSystemActorV1 } from './teamSystemActorV1.ts';

const db = sdk.makeQueryDbVersion({
  models: {
    membership: membershipV1,
    message: messageV1,
    messageAttachment: messageAttachmentV1,
    teamAdmin: teamAdminV1,
    teamInvitation: teamInvitationV1,
  },
});

export const teamSystemActorV2 = server.upgradeActor({
  from: teamSystemActorV1,
  version: 2,
  db,
  selections: {
    teamAdmin: db.findMany(teamAdminV1),
    teamInvitation: db.findMany(teamInvitationV1),
  },
  contracts: {
    removeTeamMember: removeTeamMemberV2,
    setTeamAdmin: setTeamAdminV1,
    applyInvitationAction: applyInvitationActionV1,
  },
});
