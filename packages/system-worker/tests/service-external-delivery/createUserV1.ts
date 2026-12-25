import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { primitives } from '@zerospin/shapes';

import { userV1 } from './userV1.ts';

export const createUserV1 = makeContract({
  definition: defineServiceContract('createUser'),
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
});
