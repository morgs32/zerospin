import * as sdk from '@zerospin/sdk';

import { memberIdentity } from '../memberIdentity.ts';
import { teamInvitation } from '../models/teamInvitationV1.ts';

export const invitationResponse = {
  payload: {
    invitationId: sdk.modelId({ model: teamInvitation }),
    userId: memberIdentity.userId,
  },
  failures: {
    emailUnavailable: sdk.AggregateError.schema({
      code: 'verified-emails-unavailable',
    }),
    unavailable: sdk.AggregateError.schema({ code: 'invitation-unavailable' }),
  },
};
