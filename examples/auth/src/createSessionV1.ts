import * as sdk from '@zerospin/sdk';
import { Effect } from 'effect';

import { account, accountV1 } from './accountV1.ts';
import { session, sessionV1 } from './sessionV1.ts';
import { user, userV1 } from './userV1.ts';

export const createSessionV1 = sdk.makeContract({
  definition: sdk.defineServiceContract('createSession'),
  version: 1,
  payload: {
    userId: sdk.modelId({ model: user }),
    accountId: sdk.modelId({ model: account }),
    sessionId: sdk.modelId({ model: session }),
    tokenDigest: sdk.primitives.text(),
    expiresAt: sdk.primitives.date(),
  },
  models: {
    user: { model: userV1, fields: ['emailVerified'] },
    account: { model: accountV1, fields: ['userId'] },
  },
  operations: { create: sessionV1.operations.create },
  failures: {
    mismatch: sdk.ContractError.schema({ code: 'session-credential-mismatch' }),
  },
  program: Effect.fn('auth.createSession')(function* (props) {
    const { payload, db, operations, failures } = props;
    const { userId, accountId, sessionId, tokenDigest, expiresAt } = payload;
    const owner = yield* db.findFirst(userV1, {
      where: { id: { eq: userId } },
    });
    // The credential Better Auth checked is immutable for this account ID.
    const credential = yield* db.findFirst(accountV1, {
      where: { id: { eq: accountId } },
    });
    if (!owner?.emailVerified || credential?.userId !== userId) {
      return yield* failures.mismatch.make({
        message: 'A verified user and their credential are required.',
        status: 403,
      });
    }
    yield* operations.create({
      resourceId: sessionId,
      attributes: { userId, tokenDigest, expiresAt },
    });
  }),
});
