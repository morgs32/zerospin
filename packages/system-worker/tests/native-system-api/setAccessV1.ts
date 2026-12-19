import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import { prefixId } from '@zerospin/core/models/prefixId';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { membershipV1 } from './membershipV1.ts';

export const setAccessV1 = makeAggregateContractRelease(
  defineAggregateContract('setAccess'),
  {
    version: 1,
    payload: {
      mailboxId: primitives.text(),
      userId: primitives.text(),
      grantedAt: primitives.integer({ nullable: true }),
    },
    models: {
      membership: { model: membershipV1, fields: ['mailboxId', 'userId'] },
    },
    operations: {
      create: membershipV1.operations.create,
      update: membershipV1.operations.update,
    },
    program: Effect.fn(function* (props) {
      const { db, payload, operations } = props;
      const { mailboxId, userId } = payload;
      const grantedAt =
        payload.grantedAt === null ? null : new Date(payload.grantedAt);
      const resourceId = prefixId(membershipV1, `${mailboxId}_${userId}`);
      const member = yield* db.findFirst(membershipV1, {
        where: { id: { eq: resourceId } },
      });
      if (member) {
        yield* operations.update({ resourceId, attributes: { grantedAt } });
      } else {
        yield* operations.create({
          resourceId,
          attributes: { mailboxId, userId, grantedAt },
        });
      }
    }),
  },
);
