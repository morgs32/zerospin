import { defineService } from '@zerospin/sdk';
import { makeService } from '@zerospin/sdk/server';

/* oxlint-disable eslint/no-restricted-imports -- Files owns Team Chatroom’s message and attachment models. */
import { messageAttachmentV1 } from '../../src/zerospin/models/messageAttachmentV1.ts';
import { messageV1 } from '../../src/zerospin/models/messageV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { attachmentsV1 } from './attachmentsV1.ts';

const files = defineService({ name: 'files' });
export const filesV1 = makeService({
  definition: files,
  version: 1,
  models: { message: messageV1, messageAttachment: messageAttachmentV1 },
  actors: { attachments: attachmentsV1 },
});

export const attachmentSubscriptions = {
  attachments: { service: files, version: 1, actor: attachmentsV1 },
} as const;
