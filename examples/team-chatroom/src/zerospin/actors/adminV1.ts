import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { authentication } from '../authenticate.ts';
import { inviteMemberV1 } from '../contracts/inviteMemberV1.ts';
import { revokeInvitationV1 } from '../contracts/revokeInvitationV1.ts';
import { membershipV1 } from '../models/membershipV1.ts';
import { teamAdminV1 } from '../models/teamAdminV1.ts';
import { teamInvitationV1 } from '../models/teamInvitationV1.ts';

const db = sdk.makeQueryDbVersion({
  models: {
    membership: membershipV1,
    teamAdmin: teamAdminV1,
    teamInvitation: teamInvitationV1,
  },
});

export const adminV1 = server.makeActor({
  definition: server.defineAggregateActor({ name: 'admin' }),
  version: 1,
  authentication,
  db,
  exposedModels: db.models,
  session: {},
  contracts: {
    inviteMember: inviteMemberV1,
    revokeInvitation: revokeInvitationV1,
  },
  authorize: input =>
    Effect.gen(function* () {
      const { db, identity } = input;
      const member = yield* db.findFirst(membershipV1, {
        where: { id: { eq: sdk.prefixId(membershipV1, identity.userId) } },
      });
      const admin = yield* db.findFirst(teamAdminV1, {
        where: { id: { eq: sdk.prefixId(teamAdminV1, identity.userId) } },
      });
      if (!member || !admin) return yield* new server.ActorAccessDenied();
    }),
  selections: {
    membership: db.findMany(membershipV1, {
      where: { userId: { eq: sql.placeholder('userId') } },
    }),
    teamAdmin: db.findMany(teamAdminV1, {
      where: { userId: { eq: sql.placeholder('userId') } },
    }),
    teamInvitation: db.findMany(teamInvitationV1),
  },
});
