import type { IContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import { defineService } from '@zerospin/core/service/defineService';
import { makeService } from '@zerospin/core/service/make/makeService';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { usersSystemActorV1 } from './usersSystemActorV1.ts';
import { userV1 } from './userV1.ts';

const models = { user: userV1 };
const findUsernameInput = Schema.Struct({
  userId: Schema.TemplateLiteral(['usr_', Schema.String]),
  aggregateId: Schema.NonEmptyString,
});

export const usersV1 = makeService({
  definition: defineService({ name: 'users' }),
  version: 1,
  models,
  actors: {
    system: usersSystemActorV1,
  },
  api: {
    findUsername: {
      input: findUsernameInput,
      execute: (
        db: IContractReadDb<typeof models>,
        { userId, aggregateId }: typeof findUsernameInput.Type,
      ) =>
        Effect.gen(function* () {
          const user = yield* db.findFirst(userV1, {
            where: { id: { eq: userId }, aggregateId: { eq: aggregateId } },
          });
          if (!user) return yield* Effect.fail('user-not-found' as const);
          return user.username;
        }),
    },
  },
});
