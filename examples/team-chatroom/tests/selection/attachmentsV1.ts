import { makeQueryDbVersion } from '@zerospin/sdk';
import { defineServiceActor, makeActor } from '@zerospin/sdk/server';

/* oxlint-disable eslint/no-restricted-imports -- Files owns the complete Team Chatroom message and attachment relation. */
import { messageAttachmentV1 } from '../../src/zerospin/models/messageAttachmentV1.ts';
import { messageV1 } from '../../src/zerospin/models/messageV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

const db = makeQueryDbVersion({
  models: { message: messageV1, messageAttachment: messageAttachmentV1 },
});

export const attachmentsV1 = makeActor({
  definition: defineServiceActor({ name: 'attachments' }),
  version: 1,
  subscribable: true,
  db,
  exposedModels: { messageAttachment: messageAttachmentV1 },
  selections: { messageAttachment: db.findMany(messageAttachmentV1) },
});
