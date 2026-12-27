import { makeCommandOperation } from '@zerospin/sdk';

import { users } from '../users.ts';

import { receiveInvitationV1 } from './receiveInvitationV1.ts';

export const publishInvitation = makeCommandOperation({
  destination: { service: users, version: 1 },
  contract: receiveInvitationV1,
});
