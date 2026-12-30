import * as server from '@zerospin/sdk/server';

import { accountV1 } from './actors/accountV1.ts';
import { invitationPublisherV1 } from './actors/invitationPublisherV1.ts';
import { applyVerifiedEmailsV1 } from './contracts/applyVerifiedEmailsV1.ts';
import { finishInvitationActionV1 } from './contracts/finishInvitationActionV1.ts';
import {
  readVerifiedEmailsV1,
  VerifiedEmailProviderLive,
} from './contracts/readVerifiedEmailsV1.ts';
import { addressV1 } from './models/addressV1.ts';
import { emailCheckV1 } from './models/emailCheckV1.ts';
import { invitationActionV1 } from './models/invitationActionV1.ts';
import { team } from './team.ts';
import { users } from './users.ts';

export const usersV1 = server.makeService({
  definition: users,
  version: 1,
  models: {
    address: addressV1,
    emailCheck: emailCheckV1,
    invitationAction: invitationActionV1,
  },
  subscriptions: {
    teamInvitations: {
      aggregate: team,
      version: 2,
      actor: invitationPublisherV1,
    },
  },
  actors: { account: accountV1 },
  external: { readVerifiedEmails: readVerifiedEmailsV1 },
  contracts: {
    applyVerifiedEmails: applyVerifiedEmailsV1,
    finishInvitationAction: finishInvitationActionV1,
  },
  layer: VerifiedEmailProviderLive,
});
