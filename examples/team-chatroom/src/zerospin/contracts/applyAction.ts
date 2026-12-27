import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';

import { team } from '../team.ts';

import { applyInvitationActionV1 } from './applyInvitationActionV1.ts';
import { finishInvitationActionV1 } from './finishInvitationActionV1.ts';

export const applyAction = sdk.makeCommandOperation({
  destination: { aggregate: team, version: 2 },
  contract: applyInvitationActionV1,
  onSuccess: {
    contract: finishInvitationActionV1,
    payload: ({ payload, success }) =>
      Effect.succeed({
        actionId: payload.actionId,
        userId: payload.userId,
        status: success,
      }),
  },
  onFailure: {
    contract: finishInvitationActionV1,
    payload: ({ payload }) =>
      Effect.succeed({
        actionId: payload.actionId,
        userId: payload.userId,
        status: 'failed' as const,
      }),
  },
});
