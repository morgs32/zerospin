import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import { sql } from 'drizzle-orm';

import { authentication } from '../authenticate.ts';
import { refreshInvitationsV1 } from '../contracts/refreshInvitationsV1.ts';
import { respondToInvitationV1 } from '../contracts/respondToInvitationV1.ts';
import { addressV1 } from '../models/addressV1.ts';
import { directoryInvitationV1 } from '../models/directoryInvitationV1.ts';
import { emailCheckV1 } from '../models/emailCheckV1.ts';
import { invitationActionV1 } from '../models/invitationActionV1.ts';

const db = sdk.makeQueryDbVersion({
  models: {
    address: addressV1,
    directoryInvitation: directoryInvitationV1,
    emailCheck: emailCheckV1,
    invitationAction: invitationActionV1,
  },
});
const userId = sql.placeholder('userId');
export const accountV1 = server.makeActor({
  definition: server.defineServiceActor({ name: 'account' }),
  version: 1,
  authentication,
  db,
  session: { exposedModels: db.models },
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
    directoryInvitation: db.findMany(directoryInvitationV1, {
      where: {
        OR: [
          { targetUserId: { eq: userId } },
          { respondedByUserId: { eq: userId } },
          { status: { eq: 'pending' }, address: { userId: { eq: userId } } },
        ],
      },
    }),
  },
});
