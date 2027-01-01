import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { publishTeamDigestV1 } from '../contracts/publishTeamDigestV1.ts';
import { memberActivityV1 } from '../models/memberActivityV1.ts';
import { membershipV1 } from '../models/membershipV1.ts';
import { messageAttachmentV1 } from '../models/messageAttachmentV1.ts';
import { messageV1 } from '../models/messageV1.ts';
import { teamAdminV1 } from '../models/teamAdminV1.ts';
import { teamDigestV1 } from '../models/teamDigestV1.ts';

import { authorizeMember } from './authorizeMember.ts';
import { memberV1 } from './memberV1.ts';

const db = sdk.makeQueryDbVersion({
  models: {
    membership: membershipV1,
    message: messageV1,
    messageAttachment: messageAttachmentV1,
    teamAdmin: teamAdminV1,
    teamDigest: teamDigestV1,
    memberActivity: memberActivityV1,
  },
});

function isMessageId(value: string): value is `msg_${string}` {
  return value.startsWith(`${messageV1.abbreviation}_`);
}

const isDigestId = Schema.is(teamDigestV1.table.codec.fields.id);

export const memberV2 = server.upgradeActor({
  from: memberV1,
  version: 2,
  db,
  exposedModels: {
    teamAdmin: teamAdminV1,
    memberActivity: memberActivityV1,
    teamDigest: teamDigestV1,
  },
  scheduledContracts: { publishTeamDigest: publishTeamDigestV1 },
  ownedModels: { memberActivity: memberActivityV1 },
  authorize: authorizeMember,
  operations: {
    recordActivity: memberActivityV1.operations.create,
    discardActivity: memberActivityV1.operations.delete,
  },
  onEvaluatedCommand: ({
    command,
    db,
    identity,
    operations,
    scheduleCommand,
  }) =>
    Effect.gen(function* () {
      if (command.commandName === publishTeamDigestV1.commandName) {
        if (
          command.origin !== 'scheduled' ||
          command.outcome._tag !== 'Success'
        ) {
          return;
        }
        const published = command.operations.find(
          operation =>
            'modelName' in operation &&
            operation.modelName === teamDigestV1.modelName &&
            operation.operationName === 'create',
        );
        if (
          !published ||
          !('resourceId' in published) ||
          !isDigestId(published.resourceId)
        ) {
          return;
        }
        const ownDigest = yield* db.findFirst(teamDigestV1, {
          where: {
            id: { eq: published.resourceId },
            recipientId: { eq: identity.userId },
          },
        });
        if (!ownDigest) return;
      } else if (
        command.commandName !== 'addTeamMember' &&
        command.commandName !== 'sendMessage' &&
        command.commandName !== 'setTeamAdmin'
      ) {
        return;
      }
      if (
        command.commandName === 'sendMessage' &&
        command.outcome._tag === 'Success'
      ) {
        const created = command.operations.find(
          operation =>
            'modelName' in operation &&
            operation.modelName === messageV1.modelName &&
            operation.operationName === 'create',
        );
        if (
          created &&
          'resourceId' in created &&
          isMessageId(created.resourceId)
        ) {
          const message = yield* db.findFirst(messageV1, {
            where: { id: { eq: created.resourceId } },
          });
          if (message && message.senderUserId !== identity.userId) {
            const messages = yield* db.findMany(messageV1, {
              columns: { id: true },
            });
            yield* scheduleCommand(publishTeamDigestV1, {
              key: `digest/member/${identity.userId}`,
              at: command.outcome.finalizedAt.getTime() + 600_000,
              payload: {
                recipientId: identity.userId,
                throughIndex: command.aggregateIndex,
                messageCount: messages.length,
              },
            });
          }
        }
      }
      const previous = yield* db.findMany(memberActivityV1, {
        orderBy: { position: 'desc' },
        limit: 20,
      });
      for (const row of previous.slice(19)) {
        yield* operations.discardActivity({ resourceId: row.id });
      }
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
    teamDigest: db.findMany(teamDigestV1, {
      where: {
        OR: [
          { recipientId: { isNull: true } },
          { recipientId: { eq: sql.placeholder('userId') } },
        ],
      },
    }),
    memberActivity: db.findMany(memberActivityV1, { where: { visible: true } }),
    teamAdmin: db.findMany(teamAdminV1, {
      where: { userId: { eq: sql.placeholder('userId') } },
    }),
  },
});
