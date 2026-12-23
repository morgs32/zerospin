import { readFile } from 'node:fs/promises';

import { it } from '@effect/vitest';
import { makeMockAggregateSession } from '@zerospin/browser';
import { aggregateSessionRepoDbConfig } from '@zerospin/core/aggregateSession/aggregateSessionRepoDbConfig';
import { stageAggregateSessionCommand } from '@zerospin/core/aggregateSession/stageCommand/stageAggregateSessionCommand';
import type { IInferResource } from '@zerospin/core/models/types';
import { describe, expect, onTestFinished, vi } from 'vitest';

// oxlint-disable-next-line eslint/no-restricted-imports -- Stage against the example's authored browser session.
import { teamSession } from '../src/zerospin/sessions.ts';

const timestamps = {
  version: 1,
  createdAt: new Date(0),
  updatedAt: new Date(0),
} as const;
const member = {
  ...timestamps,
  modelName: 'membership',
  id: 'mem_alice',
  userId: 'alice',
} as const;
const message = {
  messageId: 'msg_offline',
  body: 'Queued',
  attachments: [{ assetId: 'mine' }, { assetId: 'foreign' }],
} as const;

async function openTeam(
  userId: string,
  history: readonly IInferResource<typeof teamSession.models.message>[] = [],
) {
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async input => {
      const url = new URL(
        input instanceof Request ? input.url : input.toString(),
      );
      if (
        url.protocol !== 'file:' ||
        !url.pathname.endsWith('/wa-sqlite.wasm')
      ) {
        throw new Error('Unexpected network access while disconnected');
      }
      return new Response(await readFile(url), {
        headers: { 'Content-Type': 'application/wasm' },
      });
    });
  onTestFinished(() => fetch.mockRestore());
  const session = makeMockAggregateSession({
    definition: teamSession,
    claims: { aggregateId: 'red', userId },
    resources: {
      message: history,
      membership: [member],
    },
  });
  onTestFinished(() => session.dispose());
  await session.initialize();
  const initialized = session.store.getState().initialized;
  if (!initialized) throw new Error('Missing initialized Team projection');
  const { db } = initialized;
  const read = () => ({
    messages: db.query.message.findMany().sync(),
    attachments: db.query.messageAttachment
      .findMany({ orderBy: { position: 'asc' } })
      .sync(),
    commands: db
      .select()
      .from(aggregateSessionRepoDbConfig.schema.commands)
      .all(),
  });
  return { session, read };
}

describe('Team offline send', () => {
  it('stages both attachments once and takes the author from claims even on retry', async () => {
    const { session, read } = await openTeam('alice');
    const first = stageAggregateSessionCommand({
      session,
      contractName: 'sendMessage',
      payload: { ...message, senderUserId: 'bob' },
    });
    expect(first._tag).toBe('Success');
    const { messages, attachments } = read();
    expect(messages).toMatchObject([
      { id: 'msg_offline', senderUserId: 'alice', body: 'Queued' },
    ]);
    const pending = { messageId: 'msg_offline', status: 'pending' };
    expect(attachments).toMatchObject([
      { ...pending, position: 0, originalAssetId: 'mine' },
      { ...pending, position: 1, originalAssetId: 'foreign' },
    ]);

    const retry = stageAggregateSessionCommand({
      session,
      contractName: 'sendMessage',
      payload: message,
    });
    expect(retry._tag).toBe('Success');
    expect(read()).toMatchObject({ messages, attachments });
  });

  const previous = {
    ...timestamps,
    id: 'msg_offline',
    senderUserId: 'bob',
    body: 'Queued',
    modelName: 'message',
  } as const;
  const spoof = { ...message, senderUserId: 'alice' };
  const code = 'sender-not-team-member';
  for (const [userId, history, payload, failure] of [
    ['', [], spoof, { code, message: 'A verified sender is required.' }],
    [
      'bob',
      [],
      spoof,
      { code, message: 'Only a Team member can send a message.' },
    ],
    [
      'alice',
      [previous],
      { ...message, attachments: [] },
      { code: 'message-id-conflict' },
    ],
  ] as const) {
    it(`refuses ${failure.code} for "${userId}" without staging work`, async () => {
      const { session, read } = await openTeam(userId, history);
      const before = read();
      const denied = stageAggregateSessionCommand({
        session,
        contractName: 'sendMessage',
        payload,
      });
      expect(denied).toMatchObject({ _tag: 'Failure', failure });
      expect(read()).toEqual(before);
    });
  }

  const { attachments } = message;
  for (const [field, changed] of [
    ['body', { body: 'Changed' }],
    [
      'attachment count',
      { attachments: [...attachments, { assetId: 'extra' }] },
    ],
    ['attachment order', { attachments: [...attachments].reverse() }],
  ] as const) {
    it(`refuses reuse with different ${field} without replacing the original`, async () => {
      const { session, read } = await openTeam('alice');
      const send = { session, contractName: 'sendMessage' } as const;
      const staged = stageAggregateSessionCommand({
        ...send,
        payload: message,
      });
      expect(staged._tag).toBe('Success');
      const before = read();
      const conflict = stageAggregateSessionCommand({
        ...send,
        payload: { ...message, ...changed },
      });
      expect(conflict).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'message-id-conflict' },
      });
      expect(read()).toEqual(before);
    });
  }
});
