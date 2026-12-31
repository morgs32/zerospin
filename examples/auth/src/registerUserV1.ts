import * as sdk from '@zerospin/sdk';
import { Effect } from 'effect';

import { account, accountV1 } from './accountV1.ts';
import { user, userV1 } from './userV1.ts';

export const registerUserV1 = sdk.makeContract({
  definition: sdk.defineServiceContract('registerUser'),
  version: 1,
  payload: {
    userId: sdk.modelId({ model: user }),
    accountId: sdk.modelId({ model: account }),
    email: sdk.primitives.text(),
    name: sdk.primitives.text(),
    image: sdk.primitives.text({ nullable: true }),
    sealedPassword: sdk.primitives.text(),
  },
  models: { user: { model: userV1, fields: ['email'] } },
  operations: {
    createUser: userV1.operations.create,
    createAccount: accountV1.operations.create,
  },
  failures: {
    duplicate: sdk.ContractError.schema({ code: 'email-already-registered' }),
  },
  program: Effect.fn('auth.registerUser')(function* (props) {
    const { payload, db, operations, failures } = props;
    const { userId, accountId, name, image, sealedPassword } = payload;
    const email = payload.email.toLowerCase();
    // Two sign-ups can both miss the initial lookup. Only this check, inside
    // the transaction creating both rows, can establish an address conflict.
    const existing = yield* db.findFirst(userV1, {
      where: { email: { eq: email } },
    });
    if (existing) {
      return yield* failures.duplicate.make({
        message: 'Email already registered',
        status: 409,
      });
    }
    yield* operations.createUser({
      resourceId: userId,
      attributes: { email, name, image, emailVerified: false },
    });
    yield* operations.createAccount({
      resourceId: accountId,
      attributes: { userId, sealedPassword },
    });
  }),
});
