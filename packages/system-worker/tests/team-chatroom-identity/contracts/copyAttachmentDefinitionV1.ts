import * as sdk from '@zerospin/sdk/browser';
import * as Schema from 'effect/Schema';

import { messageAttachment } from '../models/messageAttachmentV1.ts';

export const copyAttachmentDefinitionV1 = sdk.defineAggregateExternalContract({
  name: 'copyAttachment',
  version: 1,
  payload: {
    teamId: sdk.primitives.text(),
    attachmentId: sdk.modelId({ model: messageAttachment }),
    userId: sdk.primitives.text(),
    assetId: sdk.primitives.text(),
  },
  response: Schema.Literals(['ready', 'failed']),
});
