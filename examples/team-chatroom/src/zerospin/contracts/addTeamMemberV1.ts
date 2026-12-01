import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { findFirst } from '@zerospin/core/contracts/findFirst';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import { prefixId } from '@zerospin/core/models/prefixId';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { membershipV1 } from '../models/membershipV1.ts';

export const addTeamMemberV1 = makeAggregateContractRelease(
  defineAggregateContract('addTeamMember'),
  {
    version: 1,
    payload: { userId: primitives.text() },
    models: { membership: { model: membershipV1, fields: ['userId'] } },
    operations: { addMember: membershipV1.operations.create },
    program: Effect.fn('addTeamMember')(function* ({
      db,
      payload: { userId },
      operations,
    }) {
      const resourceId = prefixId(membershipV1, userId);
      const member = yield* findFirst({
        db,
        model: db.models.membership,
        where: { id: { eq: resourceId } },
      });
      if (!member) {
        yield* operations.addMember({ resourceId, attributes: { userId } });
      }
    }),
  },
);
