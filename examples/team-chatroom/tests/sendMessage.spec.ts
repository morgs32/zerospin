import { it } from '@effect/vitest';
import { makeMockAggregateSession } from '@zerospin/browser';
import { aggregateSessionRepoDbConfig } from '@zerospin/core/aggregateSession/aggregateSessionRepoDbConfig';
import { stageAggregateSessionCommand } from '@zerospin/core/aggregateSession/stageCommand/stageAggregateSessionCommand';
import type { IInferResource } from '@zerospin/core/models/types';
import { describe, expect, onTestFinished } from 'vitest';

import { allowOnlyLocalSqliteWasm } from '../../../tests/support/allowOnlyLocalSqliteWasm.ts';
// oxlint-disable-next-line eslint/no-restricted-imports -- Stage against the example's authored browser session.
import { teamSession } from '../src/zerospin/teamSession.ts';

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
  allowOnlyLocalSqliteWasm();
  const session = makeMockAggregateSession({
    definition: teamSession,
    aggregateId: 'red',
    identity: { userId },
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
  it('stages both attachments once and takes the author from identity even on retry', async () => {
    const { session, read } = await openTeam('alice');
    const before = read();
    const forged = stageAggregateSessionCommand({
      session,
      contractName: 'sendMessage',
      // @ts-expect-error A caller cannot supply a protected sender.
      payload: { ...message, senderUserId: 'bob' },
    });
    expect(forged).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'session-protected-payload-field' },
    });
    expect(read()).toEqual(before);
    const first = stageAggregateSessionCommand({
      session,
      contractName: 'sendMessage',
      payload: message,
    });
    expect(first).toMatchObject({
      _tag: 'Success',
      success: {
        contractVersion: 2,
        payload: { ...message, senderUserId: 'alice' },
      },
    });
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
  const code = 'sender-not-team-member';
  for (const [userId, history, payload, failure] of [
    ['', [], message, { code, message: 'A verified sender is required.' }],
    [
      'bob',
      [],
      message,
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
