import {
  defineAggregateContract,
  makeContract,
  prefixId,
  primitives,
} from '@zerospin/sdk';
import * as Effect from 'effect/Effect';

import { membershipV1 } from './membershipV1.ts';

export const addMembersV1 = makeContract({
  definition: defineAggregateContract('addMembers'),
  version: 1,
  payload: { suffix: primitives.text() },
  operations: { create: membershipV1.operations.create },
  program: Effect.fn('addMembers')(function* ({ operations, payload }) {
    for (const userId of ['alice', 'bob']) {
      yield* operations.create({
        resourceId: prefixId(membershipV1, userId + payload.suffix),
        attributes: { userId, internalNote: `private:${userId}` },
      });
    }
  }),
});
