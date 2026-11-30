import * as sdk from '@zerospin/sdk/browser';
import * as Effect from 'effect/Effect';

import { membershipV1 } from './membershipV1.ts';

export const setMembershipV1 = sdk.makeAggregateContractRelease(
  sdk.defineAggregateContract('setMembership'),
  {
    version: 1,
    payload: {
      userId: sdk.primitives.text(),
      member: sdk.primitives.boolean(),
    },
    models: { membership: { model: membershipV1, fields: ['userId'] } },
    operations: {
      create: membershipV1.operations.create,
      remove: membershipV1.operations.delete,
    },
    program: Effect.fn('setMembership')(function* ({
      db,
      payload,
      operations,
    }) {
      const resourceId = `mem_${payload.userId}` as const;
      const existing = yield* sdk.findFirst({
        db,
        model: db.models.membership,
        where: { id: { eq: resourceId } },
      });
      if (payload.member && !existing) {
        yield* operations.create({
          resourceId,
          attributes: { userId: payload.userId },
        });
      } else if (!payload.member && existing) {
        yield* operations.remove({ resourceId });
      }
    }),
  },
);
