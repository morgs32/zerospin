import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';

import { receiveInvitationV1 } from '../contracts/receiveInvitationV1.ts';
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
export const usersSystemV1 = server.makeActor({
  definition: server.defineServiceActor({ name: 'system' }),
  version: 1,
  db,
  contracts: { receiveInvitation: receiveInvitationV1 },
  selections: {
    address: db.findMany(addressV1),
    emailCheck: db.findMany(emailCheckV1),
    invitationAction: db.findMany(invitationActionV1),
    directoryInvitation: db.findMany(directoryInvitationV1),
  },
});
