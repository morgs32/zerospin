import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { memberActivityV1 } from '../models/memberActivityV1.ts';
import { membershipV1 } from '../models/membershipV1.ts';
import { messageAttachmentV1 } from '../models/messageAttachmentV1.ts';
import { messageV1 } from '../models/messageV1.ts';
import { teamAdminV1 } from '../models/teamAdminV1.ts';

import { authorizeMember } from './authorizeMember.ts';
import { memberV1 } from './memberV1.ts';

const db = sdk.makeQueryDbVersion({
  models: {
    membership: membershipV1,
    message: messageV1,
    messageAttachment: messageAttachmentV1,
    teamAdmin: teamAdminV1,
    memberActivity: memberActivityV1,
  },
});

export const memberV2 = server.upgradeActor({
  from: memberV1,
  version: 2,
  db,
  exposedModels: { teamAdmin: teamAdminV1, memberActivity: memberActivityV1 },
  ownedModels: { memberActivity: memberActivityV1 },
  authorize: authorizeMember,
  operations: {
    recordActivity: memberActivityV1.operations.create,
    discardActivity: memberActivityV1.operations.delete,
  },
  onEvaluatedCommand: ({ command, db, operations }) =>
    Effect.gen(function* () {
      if (
        command.commandName !== 'addTeamMember' &&
        command.commandName !== 'sendMessage' &&
        command.commandName !== 'setTeamAdmin'
      )
        return;
      const previous = yield* db.findMany(memberActivityV1, {
        orderBy: { position: 'desc' },
        limit: 20,
      });
      for (const row of previous.slice(19))
        yield* operations.discardActivity({ resourceId: row.id });
      yield* operations.recordActivity({
        resourceId: sdk.prefixId(
          memberActivityV1,
          String(command.aggregateIndex),
        ),
        attributes: {
          position: command.aggregateIndex,
          commandName: command.commandName,
          outcome: command.outcome._tag,
          visible: command.commandName !== 'setTeamAdmin',
        },
      });
    }),
  selections: {
    memberActivity: db.findMany(memberActivityV1, { where: { visible: true } }),
    teamAdmin: db.findMany(teamAdminV1, {
      where: { userId: { eq: sql.placeholder('userId') } },
    }),
  },
});
