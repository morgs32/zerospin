import { readFile } from 'node:fs/promises';

import { makeMockAggregateSession } from '@zerospin/browser';
import { stageAggregateSessionCommand } from '@zerospin/core/aggregateSession/stageCommand/stageAggregateSessionCommand';
import { expect, it, vi } from 'vitest';

// oxlint-disable-next-line eslint/no-restricted-imports -- Stage against the example's authored browser session.
import { teamSession } from '../src/zerospin/sessions.ts';

it('stages a two-attachment send with the signed-in author while disconnected', async () => {
  const readWasm = vi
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
      const bytes = await readFile(url);
      return new Response(bytes, {
        headers: { 'Content-Type': 'application/wasm' },
      });
    });
  const session = makeMockAggregateSession({
    definition: teamSession,
    claims: { aggregateId: 'red', userId: 'alice' },
    resources: {
      membership: [
        {
          id: 'mem_alice',
          userId: 'alice',
          modelName: 'membership',
          version: 1,
          createdAt: new Date(0),
          updatedAt: new Date(0),
        },
      ],
    },
  });
  try {
    await session.initialize();
    const staged = stageAggregateSessionCommand({
      session,
      contractName: 'sendMessage',
      payload: {
        messageId: 'msg_offline',
        body: 'Queued',
        attachments: [{ assetId: 'mine' }, { assetId: 'foreign' }],
      },
    });
    if (staged._tag === 'Failure') expect.fail(staged.failure.message);
    const initialized = session.store.getState().initialized;
    if (!initialized) expect.fail('Missing initialized Team projection');
    const message = initialized.db.query.message
      .findFirst({
        where: { id: { eq: 'msg_offline' } },
        with: { attachments: { orderBy: { position: 'asc' } } },
      })
      .sync();
    expect(message).toMatchObject({
      senderUserId: 'alice',
      body: 'Queued',
      attachments: [
        { originalAssetId: 'mine', status: 'pending' },
        { originalAssetId: 'foreign', status: 'pending' },
      ],
    });
    const spoof = stageAggregateSessionCommand({
      session,
      contractName: 'sendMessage',
      payload: {
        messageId: 'msg_spoof',
        senderUserId: 'bob',
        body: 'Author from claims',
        attachments: [],
      },
    });
    expect(spoof._tag).toBe('Success');
    expect(
      initialized.db.query.message
        .findFirst({ where: { id: { eq: 'msg_spoof' } } })
        .sync()?.senderUserId,
    ).toBe('alice');
  } finally {
    await session.dispose();
    readWasm.mockRestore();
  }
});
