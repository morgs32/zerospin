import type { IContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import type { IRecordingOperations } from '@zerospin/core/contracts/operationDefinition';
import type { IProjectedReadModels } from '@zerospin/core/contracts/readProjection';
import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';

import { memberIdentity } from '../memberIdentity.ts';
import { emailCheckV1 } from '../models/emailCheckV1.ts';

import { readVerifiedEmailsDefinitionV1 } from './readVerifiedEmailsDefinitionV1.ts';

export const emailCheckModels = {
  emailCheck: { model: emailCheckV1, fields: ['revision'] },
} as const;
export const emailCheckOperations = {
  createCheck: emailCheckV1.operations.create,
  updateCheck: emailCheckV1.operations.update,
  readVerifiedEmails: readVerifiedEmailsDefinitionV1.externalOperation,
};

// A refresh and a response compete for the same user's latest observation.
export const requestEmailCheck = Effect.fn('requestEmailCheck')(
  function* (props: {
    db: IContractReadDb<IProjectedReadModels<typeof emailCheckModels>>;
    operations: IRecordingOperations<typeof emailCheckOperations>;
    userId: string;
    actionId: `iva_${string}` | null;
  }) {
    const { db, operations, userId, actionId } = props;
    const resourceId = sdk.prefixId(emailCheckV1, userId);
    const current = yield* db.findFirst(emailCheckV1, {
      where: { id: { eq: resourceId } },
    });
    const revision = (current?.revision ?? 0) + 1;
    if (current) {
      yield* operations.updateCheck({
        resourceId,
        attributes: { revision, status: 'pending' },
      });
    } else {
      yield* operations.createCheck({
        resourceId,
        attributes: { userId, revision, status: 'pending' },
      });
    }
    yield* operations.readVerifiedEmails({
      payload: { userId, revision, actionId },
    });
  },
);

export const refreshInvitationsV1 = sdk.makeContract({
  definition: sdk.defineServiceContract('refreshInvitations'),
  version: 1,
  payload: { userId: memberIdentity.userId },
  models: emailCheckModels,
  operations: emailCheckOperations,
  program: ({ db, operations, payload }) =>
    requestEmailCheck({
      db,
      operations,
      userId: payload.userId,
      actionId: null,
    }),
});
