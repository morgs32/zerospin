import {
  defineAggregateContract,
  makeAggregateContractRelease,
  prefixId,
  primitives,
} from '@zerospin/sdk/browser';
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
      const member = yield* db.findFirst(membershipV1, {
        where: { id: { eq: resourceId } },
      });
      if (member) yield* operations.removeMember({ resourceId });
    }),
  },
);
