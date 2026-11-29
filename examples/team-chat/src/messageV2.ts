import * as sdk from '@zerospin/sdk/browser';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { message, sendMessage } from './message.ts';

const assetIds = sdk.primitives.json({
  schema: Schema.Array(Schema.NonEmptyString),
});
export const messageV2 = sdk.upgradeModelVersion(message, {
  version: 2,
  attributes: {
    attachmentContentType: sdk.primitives.text({ nullable: true }),
    attachmentAssetIds: assetIds,
    onlyMe: sdk.primitives.boolean(),
  },
});
export const sendMessageV2 = sdk.upgradeAggregateContractRelease(sendMessage, {
  version: 2,
  claims: sdk.aggregateActorClaimsSchema,
  payload: {},
  models: { message: { model: messageV2, fields: [] } },
  operations: { post: messageV2.operations.create },
  down: ({ payload }) => Effect.succeed(payload),
  program: Effect.fn('sendMessage')(function* ({
    command,
    claims,
    payload,
    failures,
    operations,
  }) {
    const text = payload.text.trim();
    if (!claims || !text) {
      return yield* failures.invalidMessage.make({ extra: null });
    }
    if (!('id' in command)) return;
    yield* operations.post({
      resourceId: sdk.prefixId(messageV2, command.id),
      attributes: {
        author: claims.userId,
        text,
        onlyMe: false,
        attachmentContentType: null,
        attachmentAssetIds: [],
      },
    });
  }),
});

// The upload endpoint submits this command after checking the uploader and
// confirming readiness. Browser sessions cannot assign arbitrary stored assets.
export const postAttachment = sdk.makeAggregateContractRelease(
  sdk.defineAggregateContract('postAttachment'),
  {
    version: 1,
    models: { message: { model: messageV2, fields: [] } },
    payload: {
      contentType: sdk.primitives.text(),
      author: sdk.primitives.text(),
      text: sdk.primitives.text(),
      onlyMe: sdk.primitives.boolean(),
      assetId: sdk.primitives.text(),
    },
    operations: { post: messageV2.operations.create },
    program: Effect.fn('postAttachment')(function* ({
      command,
      payload,
      operations,
    }) {
      if (!('id' in command)) return;
      yield* operations.post({
        resourceId: sdk.prefixId(messageV2, command.id),
        attributes: {
          attachmentContentType: payload.contentType,
          author: payload.author,
          text: payload.text,
          onlyMe: payload.onlyMe,
          attachmentAssetIds: [payload.assetId],
        },
      });
    }),
  },
);

export const removeAttachment = sdk.makeAggregateContractRelease(
  sdk.defineAggregateContract('removeAttachment'),
  {
    version: 1,
    claims: sdk.aggregateActorClaimsSchema,
    payload: {
      messageId: sdk.modelId({
        model: {
          name: messageV2.modelName,
          abbreviation: messageV2.abbreviation,
        },
      }),
      assetId: sdk.primitives.text(),
    },
    models: {
      message: { model: messageV2, fields: ['author', 'attachmentAssetIds'] },
    },
    failures: {
      unavailable: sdk.ContractError.schema({ code: 'attachment-unavailable' }),
    },
    operations: { update: messageV2.operations.update },
    program: Effect.fn('removeAttachment')(function* ({
      db,
      claims,
      operations,
      failures,
      payload,
    }) {
      const current = yield* sdk.findFirst({
        db,
        model: db.models.message,
        where: { id: { eq: payload.messageId } },
      });
      if (
        !claims ||
        current?.author !== claims.userId ||
        !current.attachmentAssetIds.includes(payload.assetId)
      ) {
        return yield* failures.unavailable.make();
      }
      yield* operations.update({
        resourceId: current.id,
        attributes: {
          attachmentAssetIds: current.attachmentAssetIds.filter(
            id => id !== payload.assetId,
          ),
        },
      });
    }),
  },
);
