import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';

import { memberIdentity } from '../memberIdentity.ts';
import { emailCheckV1 } from '../models/emailCheckV1.ts';

import { readVerifiedEmailsDefinitionV1 } from './readVerifiedEmailsDefinitionV1.ts';

export const refreshInvitationsV1 = sdk.makeContract({
  definition: sdk.defineServiceContract('refreshInvitations'),
  version: 1,
  payload: { userId: memberIdentity.userId },
  models: {
    emailCheck: { model: emailCheckV1, fields: ['revision'] },
  },
  operations: {
    createCheck: emailCheckV1.operations.create,
    updateCheck: emailCheckV1.operations.update,
    readVerifiedEmails: readVerifiedEmailsDefinitionV1.externalOperation,
  },
  program: Effect.fn('refreshInvitations')(function* (props) {
    const { db, operations, payload } = props;
    const { userId } = payload;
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
      payload: { userId, revision },
    });
  }),
});
