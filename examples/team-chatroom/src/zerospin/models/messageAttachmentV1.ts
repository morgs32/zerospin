import * as sdk from '@zerospin/sdk/browser';

import { message } from './message.ts';

export const messageAttachmentV1 = sdk.makeModelVersion(
  sdk.defineModel({ name: 'messageAttachment', abbreviation: 'mat' }),
  {
    version: 1,
    attributes: {
      messageId: sdk.modelRef({
        model: message,
        relation: 'message',
        inverse: 'attachments',
      }),
      assetId: sdk.primitives.text(),
      position: sdk.primitives.integer(),
    },
    indexes: [{ name: 'messageAttachment_assetId', columns: ['assetId'] }],
  },
);
