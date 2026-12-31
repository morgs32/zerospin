import * as sdk from '@zerospin/sdk';
import { Effect } from 'effect';

import { user, userV1 } from './userV1.ts';

export const verifyEmailV1 = sdk.makeContract({
  definition: sdk.defineServiceContract('verifyEmail'),
  version: 1,
  payload: {
    userId: sdk.modelId({ model: user }),
    email: sdk.primitives.text(),
  },
  models: { user: { model: userV1, fields: ['email', 'emailVerified'] } },
  operations: { update: userV1.operations.update },
  failures: {
    mismatch: sdk.ContractError.schema({ code: 'verification-user-mismatch' }),
  },
  program: Effect.fn('auth.verifyEmail')(function* (props) {
    const { payload, db, operations, failures } = props;
    const existing = yield* db.findFirst(userV1, {
      where: { id: { eq: payload.userId } },
    });
    if (existing === undefined || existing.email !== payload.email) {
      return yield* failures.mismatch.make({
        message: 'The verification link does not match this user.',
        status: 400,
      });
    }
    if (!existing.emailVerified) {
      yield* operations.update({
        resourceId: existing.id,
        attributes: { emailVerified: true },
      });
    }
  }),
});
