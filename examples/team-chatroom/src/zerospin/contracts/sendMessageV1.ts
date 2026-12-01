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

export const sendMessageV1 = makeAggregateContractRelease(
  defineAggregateContract('sendMessage'),
  {
    version: 1,
    payload: {
      messageId: modelId({ model: message }),
      senderUserId: primitives.text(),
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
        fields: ['messageId', 'assetId', 'position'],
      },
    },
    operations: {
      createMessage: messageV1.operations.create,
      attachFile: messageAttachmentV1.operations.create,
    },
    program: Effect.fn('sendMessage')(function* ({
      payload,
      db,
      failures,
      operations,
    }) {
      const { messageId, senderUserId, body, attachments } = payload;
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
            (file, index) => file.assetId === attachments[index]?.assetId,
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
        yield* operations.attachFile({
          resourceId: prefixId(messageAttachmentV1, `${messageId}-${position}`),
          attributes: { messageId, assetId, position },
        });
      }
    }),
  },
);
