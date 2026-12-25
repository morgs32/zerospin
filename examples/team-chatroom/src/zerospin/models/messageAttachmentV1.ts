import * as sdk from '@zerospin/sdk/browser';

import { message } from './message.ts';

export const messageAttachment = sdk.defineModel({
  name: 'messageAttachment',
  abbreviation: 'mat',
});
export const messageAttachmentV1 = sdk.makeModel({
  definition: messageAttachment,
  version: 1,
  attributes: {
    messageId: sdk.modelRef({
      model: message,
      relation: 'message',
      inverse: 'attachments',
    }),
    originalAssetId: sdk.primitives.text(),
    status: sdk.primitives.text(),
    position: sdk.primitives.integer(),
  },
  indexes: [],
});
