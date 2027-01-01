import * as sdk from '@zerospin/sdk';

// oxlint-disable-next-line eslint/no-restricted-imports -- The Organization owns its messages.
import { messageV1 } from '../../src/zerospin/models/messageV1.ts';

export const writeOrdinaryMessageV1 = sdk.makeContract({
  definition: sdk.defineAggregateContract('writeOrdinaryMessage'),
  version: 1,
  payload: {
    suffix: sdk.primitives.text(),
    body: sdk.primitives.text(),
  },
  operations: { write: messageV1.operations.create },
  program: ({ operations, payload }) =>
    operations.write({
      resourceId: sdk.prefixId(messageV1, payload.suffix),
      attributes: { senderUserId: 'jo', body: payload.body },
    }),
});
