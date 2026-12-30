import * as sdk from '@zerospin/sdk';

import { invitationResponse } from './invitationResponse.ts';

export const acceptInvitationV1 = sdk.makeContract({
  definition: sdk.defineAggregateContract('acceptInvitation'),
  version: 1,
  ...invitationResponse,
});
