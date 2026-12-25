import * as sdk from '@zerospin/sdk/browser';

import { message } from './message.ts';

export const messageV1 = sdk.makeModel({
  definition: message,
  version: 1,
  indexes: [],
  attributes: {
    senderUserId: sdk.primitives.text(),
    body: sdk.primitives.text(),
  },
});
