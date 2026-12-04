import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { findFirst } from '@zerospin/core/contracts/findFirst';
import type { IContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';
import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModelVersion } from '@zerospin/core/models/make/makeModelVersion';
import { defineService } from '@zerospin/core/service/defineService';
import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

const userV1 = makeModelVersion(
  defineModel({ name: 'user', abbreviation: 'usr' }),
  {
    version: 1,
    attributes: {
      aggregateId: primitives.text(),
      username: primitives.text(),
    },
    indexes: [],
  },
);

export const createUserV1 = makeServiceContractRelease(
  defineServiceContract('createUser'),
  {
    version: 1,
    payload: {
      userId: primitives.id({ abbreviation: 'usr' }),
      aggregateId: primitives.text(),
      username: primitives.text(),
    },
    operations: { create: userV1.operations.create },
    program: ({ operations, payload }) =>
      operations.create({
        resourceId: payload.userId,
        attributes: {
          aggregateId: payload.aggregateId,
          username: payload.username,
        },
      }),
  },
);

const models = { user: userV1 };
const findUsernameInput = Schema.Struct({
  userId: Schema.TemplateLiteral(['usr_', Schema.String]),
  aggregateId: Schema.NonEmptyString,
});

export const usersV1 = makeServiceRelease(defineService({ name: 'users' }), {
  version: 1,
  models,
  system: { createUser: createUserV1 },
  api: {
    findUsername: {
      input: findUsernameInput,
      execute: (
        db: IContractReadDb<typeof models>,
        { userId, aggregateId }: typeof findUsernameInput.Type,
      ) =>
        Effect.gen(function* () {
          const user = yield* findFirst({
            db,
            model: db.models.user,
            where: { id: { eq: userId }, aggregateId: { eq: aggregateId } },
          });
          if (!user) return yield* Effect.fail('user-not-found' as const);
          return user.username;
        }),
    },
  },
});
