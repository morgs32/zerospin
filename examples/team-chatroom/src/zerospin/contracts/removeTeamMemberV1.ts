import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { findFirst } from '@zerospin/core/contracts/findFirst';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import { prefixId } from '@zerospin/core/models/prefixId';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { membershipV1 } from '../models/membershipV1.ts';

export const removeTeamMemberV1 = makeAggregateContractRelease(
  defineAggregateContract('removeTeamMember'),
  {
    version: 1,
    payload: { userId: primitives.text() },
    models: { membership: { model: membershipV1, fields: ['userId'] } },
    operations: { removeMember: membershipV1.operations.delete },
    program: Effect.fn('removeTeamMember')(function* ({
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
      if (member) yield* operations.removeMember({ resourceId });
    }),
  },
);
