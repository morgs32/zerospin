import { makeQueryDbVersion } from '@zerospin/sdk';
import { defineAggregateActor, makeActor } from '@zerospin/sdk/server';

// oxlint-disable-next-line eslint/no-restricted-imports -- Organization receives Files’ attachment model.
import { messageAttachmentV1 } from '../../src/zerospin/models/messageAttachmentV1.ts';

import { attachmentSubscriptions } from './filesV1.ts';
import { localMessageV1 } from './localMessageV1.ts';

const db = makeQueryDbVersion({
  models: { message: localMessageV1 },
  subscriptions: attachmentSubscriptions,
});
export const attachmentReaderV1 = makeActor({
  definition: defineAggregateActor({ name: 'reader' }),
  version: 1,
  db,
  exposedModels: {
    message: localMessageV1,
    messageAttachment: messageAttachmentV1,
  },
  selections: {
    message: db.findMany(localMessageV1),
    messageAttachment: db.findMany(messageAttachmentV1),
  },
});
