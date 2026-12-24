import {
  ContractError,
  defineAggregateContract,
  makeAggregateContractRelease,
  modelId,
  prefixId,
  primitives,
} from '@zerospin/sdk/browser';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { chatIdentity } from '../identities.ts';
import { membershipV1 } from '../models/membershipV1.ts';
import { message } from '../models/message.ts';
import { messageAttachmentV1 } from '../models/messageAttachmentV1.ts';
import { messageV1 } from '../models/messageV1.ts';

import { copyAttachmentDefinitionV1 } from './copyAttachmentDefinitionV1.ts';

export const sendMessageV2 = makeAggregateContractRelease(
  defineAggregateContract('sendMessage'),
  {
    version: 2,
    payload: {
      messageId: modelId({ model: message }),
      senderUserId: chatIdentity.userId,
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
    program: Effect.fn('sendMessage')(function* (props) {
      const { payload, aggregateId, db, failures, operations } = props;
      const { messageId, senderUserId, body, attachments } = payload;
      const sender = yield* db.findFirst(membershipV1, {
        where: { id: { eq: prefixId(membershipV1, senderUserId) } },
      });
      if (!sender) {
        return yield* failures.senderNotMember.make({
          message: 'Only a Team member can send a message.',
        });
      }

      const existing = yield* db.findFirst(messageV1, {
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
