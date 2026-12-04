import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';
import { findFirst } from '@zerospin/core/contracts/findFirst';
import { findMany } from '@zerospin/core/contracts/findMany';
import type { IContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import { prefixId } from '@zerospin/core/models/prefixId';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { memberV1 } from './actors/memberV1.ts';
import { addTeamMemberV1 } from './contracts/addTeamMemberV1.ts';
import { copyAttachmentV1 } from './contracts/copyAttachmentV1.ts';
import { finishAttachmentV1 } from './contracts/finishAttachmentV1.ts';
import { removeTeamMemberV1 } from './contracts/removeTeamMemberV1.ts';
import { sendMessageV1 } from './contracts/sendMessageV1.ts';
import { membershipV1 } from './models/membershipV1.ts';
import { messageAttachmentV1 } from './models/messageAttachmentV1.ts';
import { messageV1 } from './models/messageV1.ts';

function isAttachmentId(value: string): value is `mat_${string}` {
  return value.startsWith('mat_');
}
const memberAttachmentInput = Schema.Struct({
  userId: Schema.String,
  assetId: Schema.String,
});

const models = {
  membership: membershipV1,
  message: messageV1,
  messageAttachment: messageAttachmentV1,
};

export const teamV1 = makeAggregateRelease(defineAggregate({ name: 'team' }), {
  aggregateApiGrants: [
    { aggregateName: 'user', aggregateVersion: 1, methods: ['ownsOriginal'] },
  ],
  version: 1,
  models,
  system: {
    addTeamMember: addTeamMemberV1,
    removeTeamMember: removeTeamMemberV1,
    sendMessage: sendMessageV1,
  },
  actors: { member: memberV1 },
  external: { copyAttachment: copyAttachmentV1 },
  contracts: { finishAttachment: finishAttachmentV1 },
  api: {
    welcomeAttachments: {
      input: Schema.Struct({
        messageId: Schema.TemplateLiteral(['msg_', Schema.String]),
      }),
      execute: (
        db: IContractReadDb<typeof models>,
        { messageId }: { messageId: `msg_${string}` },
      ) =>
        findMany({
          db,
          model: db.models.messageAttachment,
          where: { messageId: { eq: messageId } },
          orderBy: { position: 'asc' },
        }).pipe(
          Effect.map(rows =>
            rows.map(row => ({
              assetId: row.originalAssetId,
              status: row.status,
            })),
          ),
        ),
    },
    findMemberAttachment: {
      input: memberAttachmentInput,
      execute: (
        db: IContractReadDb<typeof models>,
        { userId, assetId }: typeof memberAttachmentInput.Type,
      ) =>
        Effect.gen(function* () {
          const member = yield* findFirst({
            db,
            model: db.models.membership,
            where: { id: { eq: prefixId(membershipV1, userId) } },
          });
          if (!member) {
            return yield* Effect.fail('team-member-not-found' as const);
          }
          if (!isAttachmentId(assetId)) {
            return yield* Effect.fail('team-attachment-not-found' as const);
          }
          const attachment = yield* findFirst({
            db,
            model: db.models.messageAttachment,
            where: { id: { eq: assetId }, status: { eq: 'ready' } },
          });
          if (!attachment) {
            return yield* Effect.fail('team-attachment-not-found' as const);
          }
          return { assetId: attachment.id };
        }),
    },
  },
});
