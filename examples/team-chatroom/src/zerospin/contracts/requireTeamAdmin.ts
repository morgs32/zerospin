import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { membershipV1 } from '../models/membershipV1.ts';
import { teamAdminV1 } from '../models/teamAdminV1.ts';

export const adminRequired = sdk.ContractError.schema({
  code: 'team-admin-required',
});

export const requireTeamAdmin = sdk.makeGuard({
  payload: Schema.Struct({ requestedByUserId: Schema.String }),
  models: {
    membership: { model: membershipV1, fields: [] },
    teamAdmin: { model: teamAdminV1, fields: [] },
  },
  failures: { adminRequired },
  program: Effect.fn('requireTeamAdmin')(function* (input) {
    const { db, payload, failures } = input;
    const userId = payload.requestedByUserId;
    const member = yield* db.findFirst(membershipV1, {
      where: { id: { eq: sdk.prefixId(membershipV1, userId) } },
    });
    const admin = yield* db.findFirst(teamAdminV1, {
      where: { id: { eq: sdk.prefixId(teamAdminV1, userId) } },
    });
    if (!member || !admin) {
      return yield* failures.adminRequired.make({
        message: 'Only a current team administrator can manage invitations.',
      });
    }
  }),
});
