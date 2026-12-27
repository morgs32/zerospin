import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';

import {
  invitationAction,
  invitationActionV1,
} from '../models/invitationActionV1.ts';

export const finishInvitationActionV1 = sdk.makeContract({
  definition: sdk.defineServiceContract('finishInvitationAction'),
  version: 1,
  payload: {
    actionId: sdk.modelId({ model: invitationAction }),
    userId: sdk.primitives.text(),
    status: sdk.primitives.enum({
      values: ['accepted', 'declined', 'refused', 'failed'],
    }),
  },
  models: {
    invitationAction: {
      model: invitationActionV1,
      fields: ['userId', 'status'],
    },
  },
  operations: { finish: invitationActionV1.operations.update },
  program: Effect.fn('finishInvitationAction')(function* ({
    db,
    operations,
    payload,
  }) {
    const { actionId } = payload;
    const request = yield* db.findFirst(invitationActionV1, {
      where: { id: { eq: actionId } },
    });
    if (request?.status === 'pending' && request.userId === payload.userId) {
      yield* operations.finish({
        resourceId: actionId,
        attributes: { status: payload.status },
      });
    }
  }),
});
