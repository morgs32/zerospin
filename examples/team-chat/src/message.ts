import * as sdk from '@zerospin/sdk/browser';
import * as Effect from 'effect/Effect';

export const message = sdk.makeModelVersion(
  sdk.defineModel({ name: 'message', abbreviation: 'msg' }),
  {
    version: 1,
    attributes: { author: sdk.primitives.text(), text: sdk.primitives.text() },
    indexes: [],
  },
);

export const sendMessage = sdk.makeAggregateContractRelease(
  sdk.defineAggregateContract('sendMessage'),
  {
    version: 1,
    claims: sdk.aggregateActorClaimsSchema,
    models: { message: { model: message, fields: [] } },
    payload: { text: sdk.primitives.text() },
    failures: {
      invalidMessage: sdk.ContractError.schema({ code: 'invalid-message' }),
    },
    operations: { post: message.operations.create },
    program: Effect.fn('sendMessage')(function* ({
      command,
      claims,
      payload,
      failures,
      operations,
    }) {
      const text = payload.text.trim();
      if (!claims || !text)
        return yield* failures.invalidMessage.make({ extra: null });
      // The Node assigns command identity after staging. Materialize the message
      // once that identity exists so execution and replay use the same row ID.
      if (!('id' in command)) return;
      yield* operations.post({
        resourceId: sdk.prefixId(message, command.id),
        attributes: { author: claims.userId, text },
      });
    }),
  },
);
