import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import { sql } from 'drizzle-orm';

import { authentication } from '../authenticate.ts';
import { refreshInvitationsV1 } from '../contracts/refreshInvitationsV1.ts';
import { respondToInvitationV1 } from '../contracts/respondToInvitationV1.ts';
import { addressV1 } from '../models/addressV1.ts';
import { emailCheckV1 } from '../models/emailCheckV1.ts';
import { invitationActionV1 } from '../models/invitationActionV1.ts';
import { teamInvitations } from '../models/teamInvitations.ts';

const db = sdk.makeQueryDbVersion({
  models: {
    address: addressV1,
    teamInvitations_teamInvitation: teamInvitations.teamInvitation,
    emailCheck: emailCheckV1,
    invitationAction: invitationActionV1,
  },
});
const userId = sql.placeholder('userId');
const address = db.config.relations.address.table;
const verifiedEmails = sql`select ${address.email} from ${address} where ${address.userId} = ${userId}`;

export const accountV1 = server.makeActor({
  definition: server.defineServiceActor({ name: 'account' }),
  version: 1,
  authentication,
  db,
  exposedModels: db.models,
  session: {},
  contracts: {
    refreshInvitations: refreshInvitationsV1,
    respondToInvitation: respondToInvitationV1,
  },
  selections: {
    address: db.findMany(addressV1, { where: { userId: { eq: userId } } }),
    emailCheck: db.findMany(emailCheckV1, {
      where: { userId: { eq: userId } },
    }),
    invitationAction: db.findMany(invitationActionV1, {
      where: { userId: { eq: userId } },
    }),
    teamInvitations_teamInvitation: db.findMany(
      teamInvitations.teamInvitation,
      {
        where: {
          OR: [
            { targetUserId: { eq: userId } },
            { respondedByUserId: { eq: userId } },
            {
              status: { eq: 'pending' },
              RAW: row => sql`${row.targetEmail} in (${verifiedEmails})`,
            },
          ],
        },
      },
    ),
  },
});
