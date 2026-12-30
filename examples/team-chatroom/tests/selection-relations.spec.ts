import { describe, expect, it } from '@effect/vitest';
import { prepareReadQuery } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeQueryDbVersion } from '@zerospin/sdk';
import { makeSystem } from '@zerospin/sdk/server';

/* oxlint-disable eslint/no-restricted-imports -- Share Team Chatroom’s message and attachment declarations across owners. */
import { messageAttachmentV1 } from '../src/zerospin/models/messageAttachmentV1.ts';
import { messageV1 } from '../src/zerospin/models/messageV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { attachmentOrganizationV1 } from './selection/attachmentOrganizationV1.ts';
import { attachmentReaderV1 } from './selection/attachmentReaderV1.ts';
import { attachmentsV1 } from './selection/attachmentsV1.ts';
import { attachmentSubscriptions, filesV1 } from './selection/filesV1.ts';
import { joiningOrganizationV1 } from './selection/joiningOrganizationV1.ts';
import { localMessageV1 } from './selection/localMessageV1.ts';
import { readerOrganizationV1 } from './selection/readerOrganizationV1.ts';

describe('Message relations across a Files subscription', () => {
  const { db } = attachmentsV1;
  const local = makeQueryDbVersion({
    models: { message: messageV1 },
    subscriptions: attachmentSubscriptions,
  });

  it('keeps the attachment’s message relation on Files', () => {
    const options = { with: { message: true } } as const;
    const query = db.findFirst(messageAttachmentV1, options);
    expect(prepareReadQuery(query).request.models).toHaveProperty('message');
    // @ts-expect-error Files only sends the message ID to Organization.
    const invalid = local.findFirst(messageAttachmentV1, options);
    expect(() => prepareReadQuery(invalid)).toThrow(
      'Unknown read relation messageAttachment.message',
    );
  });

  it('keeps the inverse attachments relation on Files', () => {
    const options = { with: { attachments: true } } as const;
    const query = db.findFirst(messageV1, options);
    expect(prepareReadQuery(query).request.models).toHaveProperty(
      'messageAttachment',
    );
    // @ts-expect-error Local messages do not own attachments from Files.
    const invalid = local.findFirst(messageV1, options);
    expect(() => prepareReadQuery(invalid)).toThrow(
      'Unknown read relation message.attachments',
    );
  });

  it('augments the System Actor without binding Files to an unrelated local message', () => {
    const { db } = attachmentOrganizationV1.actors.system;
    expect(db.models.message).toBe(localMessageV1);
    expect(db.serviceModels?.messageAttachment).toBe(messageAttachmentV1);
  });

  it('lets an Actor expose the local message alongside an unrelated Files attachment', () => {
    const system = makeSystem({
      name: 'chatroom',
      aggregates: { organization: { releases: { 1: readerOrganizationV1 } } },
      services: { files: { releases: { 1: filesV1 } } },
    });
    expect(system.aggregates.organization.releases[1].actors.reader).toBe(
      attachmentReaderV1,
    );
  });

  it('rejects an Actor that joined local messages to Files before composition', () => {
    expect(() =>
      makeSystem({
        name: 'chatroom',
        aggregates: {
          organization: { releases: { 1: joiningOrganizationV1 } },
        },
        services: { files: { releases: { 1: filesV1 } } },
      }),
    ).toThrow(
      'Actor reader.message cannot join subscribed model messageAttachment',
    );
  });
});
