import { expect, it } from '@effect/vitest';
import { prepareReadQuery } from '@zerospin/core/models/make/makeQueryDbVersion';
import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';

/* oxlint-disable eslint/no-restricted-imports -- Share Team Chatroom’s message and attachment declarations across owners. */
import { messageAttachmentV1 as messageAttachment } from '../src/zerospin/models/messageAttachmentV1.ts';
import { messageV1 as message } from '../src/zerospin/models/messageV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

const db = sdk.makeQueryDbVersion({ models: { message, messageAttachment } });
const attachments = server.makeActor({
  definition: server.defineServiceActor({ name: 'attachments' }),
  version: 1,
  subscribable: true,
  db,
  exposedModels: { messageAttachment },
  selections: { messageAttachment: db.findMany(messageAttachment) },
});
const files = sdk.defineService({ name: 'files' });
const subscriptions = {
  attachments: { service: files, version: 1 as const, actor: attachments },
};

const local = sdk.makeQueryDbVersion({ models: { message }, subscriptions });

it('keeps the attachment’s message relation on Files', () => {
  const options = { with: { message: true } } as const;
  const query = db.findFirst(messageAttachment, options);
  expect(prepareReadQuery(query).request.models).toHaveProperty('message');
  // @ts-expect-error Files only sends the message ID to Organization.
  const invalid = local.findFirst(messageAttachment, options);
  expect(() => prepareReadQuery(invalid)).toThrow(
    'Unknown read relation messageAttachment.message',
  );
});

it('keeps the inverse attachments relation on Files', () => {
  const options = { with: { attachments: true } } as const;
  const query = db.findFirst(message, options);
  expect(prepareReadQuery(query).request.models).toHaveProperty(
    'messageAttachment',
  );
  // @ts-expect-error Local messages do not own attachments from Files.
  const invalid = local.findFirst(message, options);
  expect(() => prepareReadQuery(invalid)).toThrow(
    'Unknown read relation message.attachments',
  );
});

const archive = server.makeService({
  definition: files,
  version: 1,
  models: { message, messageAttachment },
  actors: { attachments },
});
const localMessage = sdk.makeModel({
  definition: sdk.defineModel({ name: 'message', abbreviation: 'lmg' }),
  version: 1,
  attributes: { body: sdk.primitives.text() },
  indexes: [],
});
const models = { message: localMessage };

it('augments the System Actor without binding Files to an unrelated local message', () => {
  const ownerDb = sdk.makeQueryDbVersion({ models });
  const system = server.makeActor({
    definition: server.defineAggregateActor({ name: 'system' }),
    version: 1,
    db: ownerDb,
    selections: { message: ownerDb.findMany(localMessage) },
  });
  const organization = server.makeAggregate({
    definition: sdk.defineAggregate({ name: 'organization' }),
    version: 1,
    models,
    actors: { system },
    subscriptions,
  });
  expect(organization.actors.system.db.models.message).toBe(localMessage);
  expect(organization.actors.system.db.serviceModels?.messageAttachment).toBe(
    messageAttachment,
  );
});

it('lets an Actor expose the local message alongside an unrelated Files attachment', () => {
  const readerDb = sdk.makeQueryDbVersion({ models, subscriptions });
  const reader = server.makeActor({
    definition: server.defineAggregateActor({ name: 'reader' }),
    version: 1,
    db: readerDb,
    exposedModels: { message: localMessage, messageAttachment },
    selections: {
      message: readerDb.findMany(localMessage),
      messageAttachment: readerDb.findMany(messageAttachment),
    },
  });
  const organization = server.makeAggregate({
    definition: sdk.defineAggregate({ name: 'organization' }),
    version: 1,
    models,
    actors: { reader },
    subscriptions,
  });
  const system = server.makeSystem({
    name: 'chatroom',
    aggregates: { organization: { releases: { 1: organization } } },
    services: { files: { releases: { 1: archive } } },
  });
  expect(system.aggregates.organization.releases[1].actors.reader).toBe(reader);
});

it('rejects an Actor that joined local messages to Files before composition', () => {
  const reader = server.makeActor({
    definition: server.defineAggregateActor({ name: 'reader' }),
    version: 1,
    db,
    exposedModels: { message },
    selections: {
      message: db.findMany(message, { where: { attachments: true } }),
    },
  });
  const organization = server.makeAggregate({
    definition: sdk.defineAggregate({ name: 'organization' }),
    version: 1,
    models: { message },
    actors: { reader },
    subscriptions,
  });
  expect(() =>
    server.makeSystem({
      name: 'chatroom',
      aggregates: { organization: { releases: { 1: organization } } },
      services: { files: { releases: { 1: archive } } },
    }),
  ).toThrow(
    'Actor reader.message cannot join subscribed model messageAttachment',
  );
});
