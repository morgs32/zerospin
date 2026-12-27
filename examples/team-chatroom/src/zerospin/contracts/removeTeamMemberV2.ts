import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';

import { membershipV1 } from '../models/membershipV1.ts';
import { teamAdminV1 } from '../models/teamAdminV1.ts';

import { removeTeamMemberV1 } from './removeTeamMemberV1.ts';

export const removeTeamMemberV2 = sdk.upgradeContract({
  from: removeTeamMemberV1,
  version: 2,
  down: ({ payload }) => Effect.succeed(payload),
  models: { teamAdmin: { model: teamAdminV1, fields: [] } },
  operations: { removeAdmin: teamAdminV1.operations.delete },
  program: Effect.fn('removeTeamMember')(function* (input) {
    const { db, payload, operations } = input;
    const { userId } = payload;
    const admin = yield* db.findFirst(teamAdminV1, {
      where: { id: { eq: sdk.prefixId(teamAdminV1, userId) } },
    });
    if (admin) yield* operations.removeAdmin({ resourceId: admin.id });

    const member = yield* db.findFirst(membershipV1, {
      where: { id: { eq: sdk.prefixId(membershipV1, userId) } },
    });
    if (member) yield* operations.removeMember({ resourceId: member.id });
  }),
});
