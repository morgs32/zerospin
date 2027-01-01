import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';

// oxlint-disable-next-line eslint/no-restricted-imports -- The fixture writes its owning Organization membership.
import { membershipV1 } from '../../src/zerospin/models/membershipV1.ts';

export const refreshMembershipV1 = sdk.makeContract({
  definition: sdk.defineAggregateContract('refreshMembership'),
  version: 1,
  payload: {},
  models: { membership: { model: membershipV1, fields: ['userId'] } },
  operations: { refresh: membershipV1.operations.update },
  program: ({ db, operations }) =>
    Effect.gen(function* () {
      const member = yield* db.findFirst(membershipV1, {});
      if (member) {
        yield* operations.refresh({
          resourceId: member.id,
          attributes: { userId: member.userId },
        });
      }
    }),
});
