import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';

import { userId } from './userId';
import { userModel } from './userModel';
import { userV1 } from './userV1';

export const createUserV1 = sdk.makeContract({
  definition: sdk.defineAggregateContract('createUser'),
  version: 1,
  payload: { id: sdk.modelId({ model: userModel }) },
  models: { user: { model: userV1, fields: [] } },
  failures: {
    invalidId: sdk.ContractError.schema({ code: 'invalid-user-id' }),
  },
  operations: { create: userV1.operations.create },
  program: Effect.fn('createUser.program')(function* ({
    db,
    failures,
    payload,
    operations,
  }) {
    if (payload.id !== userId) {
      return yield* failures.invalidId.make({ message: 'Expected usr_user.' });
    }
    const user = yield* db.findFirst(userV1, { where: { id: { eq: userId } } });
    if (user !== undefined) return;
    yield* operations.create({
      resourceId: payload.id,
      attributes: { username: null },
    });
  }),
});
