import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { findFirst } from '@zerospin/core/contracts/findFirst';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import { modelId } from '@zerospin/core/models/modelId';
import { prefixId } from '@zerospin/core/models/prefixId';
import { ContractError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { membershipV1 } from '../models/membershipV1.ts';
import { message } from '../models/message.ts';
import { messageAttachmentV1 } from '../models/messageAttachmentV1.ts';
import { messageV1 } from '../models/messageV1.ts';

import { copyAttachmentDefinitionV1 } from './copyAttachmentDefinitionV1.ts';

export const sendMessageV1 = makeAggregateContractRelease(
  defineAggregateContract('sendMessage'),
  {
    version: 1,
    payload: {
      messageId: modelId({ model: message }),
      senderUserId: primitives.text({ nullable: true, defaultValue: null }),
      body: primitives.text(),
      attachments: primitives.json({
        schema: Schema.Array(Schema.Struct({ assetId: Schema.NonEmptyString })),
      }),
    },
    failures: {
      senderNotMember: ContractError.schema({
        code: 'sender-not-team-member',
      }),
      messageConflict: ContractError.schema({
        code: 'message-id-conflict',
      }),
    },
    models: {
      membership: { model: membershipV1, fields: ['userId'] },
      message: { model: messageV1, fields: ['senderUserId', 'body'] },
      messageAttachment: {
        model: messageAttachmentV1,
        fields: ['messageId', 'originalAssetId', 'position', 'status'],
      },
    },
    operations: {
      createMessage: messageV1.operations.create,
      attachFile: messageAttachmentV1.operations.create,
      copyAttachment: copyAttachmentDefinitionV1.externalOperation,
    },
    program: Effect.fn('sendMessage')(function* ({
      payload,
      claims,
      aggregateId,
      command,
      db,
      failures,
      operations,
    }) {
      const { messageId, body, attachments } = payload;
      const senderUserId =
        'kind' in command && command.kind === 'system'
          ? payload.senderUserId
          : claims?.userId;
      if (typeof senderUserId !== 'string' || !senderUserId) {
        return yield* failures.senderNotMember.make({
          message: 'A verified sender is required.',
        });
      }
      const sender = yield* findFirst({
        db,
        model: db.models.membership,
        where: { id: { eq: prefixId(membershipV1, senderUserId) } },
      });
      if (!sender) {
        return yield* failures.senderNotMember.make({
          message: 'Only a Team member can send a message.',
        });
      }

      const existing = yield* findFirst({
        db,
        model: db.models.message,
        where: { id: { eq: messageId } },
        with: { attachments: { orderBy: { position: 'asc' } } },
      });
      if (existing) {
        if (
          existing.senderUserId === senderUserId &&
          existing.body === body &&
          existing.attachments.length === attachments.length &&
          existing.attachments.every(
            (file, index) =>
              file.originalAssetId === attachments[index]?.assetId,
          )
        ) {
          return;
        }
        return yield* failures.messageConflict.make({
          message:
            'This message ID has already been used for a different message.',
        });
      }

      yield* operations.createMessage({
        resourceId: messageId,
        attributes: { senderUserId, body },
      });
      for (const [position, { assetId }] of attachments.entries()) {
        const attachmentId = prefixId(
          messageAttachmentV1,
          `${messageId}-${position}`,
        );
        yield* operations.attachFile({
          resourceId: attachmentId,
          attributes: {
            messageId,
            originalAssetId: assetId,
            position,
            status: 'pending',
          },
        });
        yield* operations.copyAttachment({
          payload: {
            teamId: aggregateId,
            attachmentId,
            userId: senderUserId,
            assetId,
          },
        });
      }
    }),
  },
);
