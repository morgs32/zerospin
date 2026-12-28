import { makeQueryDbVersion } from '@zerospin/sdk';
import { defineAggregateActor, makeActor } from '@zerospin/sdk/server';
import { sql } from 'drizzle-orm';

/* oxlint-disable eslint/no-restricted-imports -- Exercise Team Chatroom's published invitation and membership models. */
import { membershipV1 } from '../../src/zerospin/models/membershipV1.ts';
import { publishedInvitationV1 } from '../../src/zerospin/models/publishedInvitationV1.ts';
import { teamInvitationV1 } from '../../src/zerospin/models/teamInvitationV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

const directoryDb = makeQueryDbVersion({
  models: {
    teamInvitation: teamInvitationV1,
    membership: membershipV1,
  },
});
const member = directoryDb.config.relations.membership.table;
export const directory = makeActor({
  definition: defineAggregateActor({ name: 'directory' }),
  version: 1,
  db: directoryDb,
  publication: {
    exposedModels: {
      teamInvitation: publishedInvitationV1,
      membership: membershipV1,
    },
  },
  selections: {
    teamInvitation: directoryDb.findMany(teamInvitationV1, {
      where: {
        RAW: row =>
          sql`${row.targetUserId} not in (select ${member.userId} from ${member})`,
      },
    }),
    membership: directoryDb.findMany(membershipV1),
  },
});
