import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';

import { membershipV1 } from '../models/membershipV1.ts';
import { teamAdminV1 } from '../models/teamAdminV1.ts';

export const setTeamAdminV1 = sdk.makeContract({
  definition: sdk.defineAggregateContract('setTeamAdmin'),
  version: 1,
  payload: { userId: sdk.primitives.text(), admin: sdk.primitives.boolean() },
  models: {
    membership: { model: membershipV1, fields: [] },
    teamAdmin: { model: teamAdminV1, fields: [] },
  },
  failures: {
    notMember: sdk.ContractError.schema({ code: 'team-member-required' }),
  },
  operations: {
    grant: teamAdminV1.operations.create,
    demote: teamAdminV1.operations.delete,
  },
  program: Effect.fn('setTeamAdmin')(function* (input) {
    const { db, payload, failures, operations } = input;
    const { userId, admin } = payload;
    const member = yield* db.findFirst(membershipV1, {
      where: { id: { eq: sdk.prefixId(membershipV1, userId) } },
    });
    if (!member) {
      return yield* failures.notMember.make({
        message: 'Only a current team member can hold the admin role.',
      });
    }
    const resourceId = sdk.prefixId(teamAdminV1, userId);
    const current = yield* db.findFirst(teamAdminV1, {
      where: { id: { eq: resourceId } },
    });
    if (admin && !current) {
      yield* operations.grant({ resourceId, attributes: { userId } });
    } else if (!admin && current) {
      yield* operations.demote({ resourceId });
    }
  }),
});
