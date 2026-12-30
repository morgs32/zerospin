import * as sdk from '@zerospin/sdk';

import { invitationResponse } from './invitationResponse.ts';

export const declineInvitationV1 = sdk.makeContract({
  definition: sdk.defineAggregateContract('declineInvitation'),
  version: 1,
  ...invitationResponse,
});
