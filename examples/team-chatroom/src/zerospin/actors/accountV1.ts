import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import { sql } from 'drizzle-orm';

import { authentication } from '../authenticate.ts';
import { refreshInvitationsV1 } from '../contracts/refreshInvitationsV1.ts';
import { addressV1 } from '../models/addressV1.ts';
import { emailCheckV1 } from '../models/emailCheckV1.ts';
import { teamInvitationV1 } from '../models/teamInvitationV1.ts';

const db = sdk.makeQueryDbVersion({
  models: {
    address: addressV1,
    teamInvitation: teamInvitationV1,
    emailCheck: emailCheckV1,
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
  },
  selections: {
    address: db.findMany(addressV1, { where: { userId: { eq: userId } } }),
    emailCheck: db.findMany(emailCheckV1, {
      where: { userId: { eq: userId } },
    }),
    teamInvitation: db.findMany(teamInvitationV1, {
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
    }),
  },
});
