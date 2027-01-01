import { expect, test } from 'bun:test';

import * as Bun from 'bun';

import { serveTeamWorkerd } from './serveTeamWorkerd.mjs';

/*
 * 1. Disconnect Bob and retain his predicted message at pushIndex 1.
 * 2. Let Alice take that ID while Bob is online but still has the original.
 * 3. Expire the first push, renew, then resolve only Bob's original as a conflict.
 * 4. Deliver a scheduled Team command to both open selections without a Node submission.
 * 5. Interrupt Bob’s recovery while Alice stays live, then recover Bob’s missing rows.
 */
test('renews the offline Team original and receives scheduled work without Node journal entries', async () => {
  await using fixture = await serveTeamWorkerd();
  await using view = new Bun.WebView({
    backend: {
      type: 'chrome',
      url: false,
      argv: ['--allow-insecure-localhost'],
    },
    console,
  });
  await view.navigate(fixture.url);
  await view.evaluate(
    'import("./team-chatroom.driver.js").then(module=>{globalThis.team=module})',
  );
  await view.evaluate(
    'team.open("moderator").then(actor=>{globalThis.bob=actor})',
  );
  await view.evaluate(
    'team.open("member").then(actor=>{globalThis.alice=actor})',
  );
  try {
    // 1. Stop network delivery. The local SQLite producer still assigns the edit.
    await view.evaluate('bob.network("offline")');
    expect(
      await view.evaluate(
        `bob.stageAggregateSessionCommand({session:bob.session,contractName:"sendMessage",payload:{messageId:"msg_shared",body:"Bob offline",attachments:[]}})._tag`,
      ),
    ).toBe('Success');
    const pending = await view.evaluate(
      'bob.readWhen(s => s.pushIndex===1 && s.synchronization==="offline")',
    );
    expect(pending).toMatchObject({
      outcomeIndex: 0,
      message: { senderUserId: 'user_bob', body: 'Bob offline' },
      commands: [{ pushIndex: 1, aggregateIndex: null }],
    });

    expect(JSON.parse(pending.commands[0].payload)).toEqual({
      messageId: 'msg_shared',
      body: 'Bob offline',
      senderUserId: 'user_bob',
      attachments: '[]',
    });
    const staged = (
      await view.evaluate('bob.session.readSubmissions({limit:2})')
    )[0];
    expect(staged).toMatchObject({ pushIndex: 1, outcome: null });
    expect(staged.sessionId).toMatch(/^sesn_/);
    expect(staged.stagingOutcome).toBeTruthy();
    expect(
      await view.evaluate('alice.session.readSubmissions({limit:2})'),
    ).toEqual([]);

    // 2. Alice stays live while Bob recovers her committed resource and keeps his original.
    expect(
      await view.evaluate(
        `alice.stageAggregateSessionCommand({session:alice.session,contractName:"sendMessage",payload:{messageId:"msg_shared",body:"Alice online",attachments:[]}})._tag`,
      ),
    ).toBe('Success');
    await view.evaluate('alice.readWhen(s => s.outcomeIndex===1)');
    await view.evaluate('bob.network("online")');
    const selected = { senderUserId: 'user_alice', body: 'Alice online' };
    const live = await view.evaluate(
      'bob.readWhen(s => s.message?.senderUserId==="user_alice")',
    );
    expect(live).toMatchObject({
      nodeId: pending.nodeId,
      message: selected,
      pushIndex: 1,
      outcomeIndex: 0,
      commands: [{ pushIndex: 1, aggregateIndex: null }],
      pushes: [],
    });

    // 3. The System clock crosses the deadline before the first socket push.
    await fixture.expire();
    await view.evaluate('bob.renewAndResume()');
    const resolved = await view.evaluate(
      'bob.readWhen(s => s.outcomeIndex===1)',
    );
    expect(resolved).toMatchObject({
      nodeId: pending.nodeId,
      message: selected,
      commands: [{ pushIndex: 1, failure: { code: 'message-id-conflict' } }],
    });
    const original = {
      nodeId: pending.nodeId,
      pushIndex: 1,
      contractVersion: 2,
      payload: pending.commands[0].payload,
    };
    expect(resolved.pushes).toEqual([original, original]);
    const peer = await view.evaluate(
      `alice.readWhen(s => s.aggregateIndex===${resolved.aggregateIndex} && s.outcomeIndex===1)`,
    );
    expect(peer.nodeId).not.toBe(pending.nodeId);
    expect(peer.message).toEqual(resolved.message);
    expect(peer.commands).toMatchObject([{ pushIndex: 1, failure: null }]);
    expect(peer.commands).toHaveLength(1);
    expect(resolved.commands).toHaveLength(1);
    const { history, admission, following } = await fixture.history();
    expect(history).toHaveLength(3);
    expect(
      await view.evaluate('alice.session.readSubmissions({limit:2})'),
    ).toMatchObject([
      {
        id: history[1].id,
        sessionIndex: 1,
        pushIndex: 1,
        outcome: { _tag: 'Success' },
      },
    ]);
    expect(
      await view.evaluate('bob.session.readSubmissions({limit:2})'),
    ).toMatchObject([
      {
        id: history[2].id,
        sessionId: staged.sessionId,
        pushIndex: 1,
        outcome: {
          _tag: 'Failure',
          failure: { code: 'message-id-conflict' },
        },
      },
    ]);
    expect(admission).toMatchObject({
      ...original,
      id: history[2].id,
      aggregateIndex: resolved.commands[0].aggregateIndex,
    });
    expect(following).toBeNull();
    expect(history).toMatchObject([
      {
        origin: 'initialization',
        actorName: 'moderator',
        actorVersion: 1,
        operations: [{ resourceId: 'msg_welcome' }],
      },
      {
        actorName: 'member',
        outcome: { _tag: 'Success' },
        nodeId: peer.nodeId,
        payload: peer.commands[0].payload,
        aggregateIndex: peer.commands[0].aggregateIndex,
        operations: [{ resourceId: 'msg_shared' }],
      },
      {
        ...original,
        actorName: 'moderator',
        aggregateIndex: resolved.commands[0].aggregateIndex,
        claims: { expiresAt: Date.UTC(2100, 0, 1, 1) },
        operations: [],
        outcome: { _tag: 'Failure', failure: { code: 'message-id-conflict' } },
      },
    ]);

    // 4. Confirm the scheduled work does not enter either Node’s journal.
    await fixture.schedule();
    const sourceIndex = resolved.aggregateIndex + 1;
    let scheduled;
    for (let attempt = 0; attempt < 200 && !scheduled; attempt++) {
      scheduled = await fixture.scheduledAdmission(sourceIndex);
      if (!scheduled) await Bun.sleep(25);
    }
    expect(scheduled).toMatchObject({
      occurrence: {
        ownerIndex: sourceIndex + 1,
        id: expect.stringMatching(/^cmd_/),
      },
      command: {
        id: scheduled?.occurrence.id,
        aggregateId: 'renewal',
        aggregateName: 'team',
        aggregateVersion: 2,
        aggregateIndex: sourceIndex + 1,
        commandName: 'writeBrowserScheduleMarker',
        origin: 'scheduled',
        schedule: { key: 'browser-journal', sourceIndex },
      },
    });
    expect(JSON.parse(scheduled.command.payload)).toEqual({
      userId: 'user_schedule_marker',
    });
    const after = await view.evaluate(
      `Promise.all([bob, alice].map(actor => actor.readWhen(
        s => s.aggregateIndex >= ${scheduled.occurrence.ownerIndex} && s.scheduleMarker
      )))`,
    );
    for (const [index, baseline] of [resolved, peer].entries()) {
      expect(after[index]).toMatchObject({
        nodeId: baseline.nodeId,
        pushIndex: baseline.pushIndex,
        outcomeIndex: baseline.outcomeIndex,
        message: baseline.message,
        scheduleMarker: { userId: 'user_schedule_marker' },
      });
      expect(after[index].commands).toEqual(baseline.commands);
    }
    expect(after[0].pushes).toEqual(resolved.pushes);

    // 5. A dropped frame leaves Bob behind. The next live range forces an
    // authenticated repair, including the missed row, while Alice stays live.
    await view.evaluate(`(() => {
      globalThis.bobInterrupted = bob.readWhen(s => s.synchronization === 'offline');
      return bob.dropNextLivePatch({ interruptRecovery: true });
    })()`);
    for (const [offset, id] of ['msg_tail_one', 'msg_tail_two'].entries()) {
      expect(
        await view.evaluate(
          `alice.stageAggregateSessionCommand({session:alice.session,contractName:"sendMessage",payload:{messageId:"${id}",body:"${id}",attachments:[]}})._tag`,
        ),
      ).toBe('Success');
      await view.evaluate(
        `alice.readWhen(s => s.outcomeIndex===${offset + 2})`,
      );
      if (offset === 0) await view.evaluate('bob.waitForDroppedPatch()');
    }
    const interrupted = await view.evaluate('bobInterrupted');
    expect(interrupted.aggregateIndex).toBe(after[0].aggregateIndex);
    expect(interrupted.messages.map(row => row.id)).not.toContain(
      'msg_tail_two',
    );
    const repaired = await view.evaluate(
      'bob.readWhen(s => s.messages.some(row => row.id==="msg_tail_two"))',
    );
    expect(repaired.messages.map(row => row.id)).toEqual(
      expect.arrayContaining(['msg_tail_one', 'msg_tail_two']),
    );
    expect(repaired).toMatchObject({
      nodeId: pending.nodeId,
      pushIndex: 1,
      outcomeIndex: 1,
    });
    expect(
      await view.evaluate('bob.session.readSubmissions({limit:2})'),
    ).toMatchObject([{ pushIndex: 1, outcome: { _tag: 'Failure' } }]);
  } finally {
    await view.evaluate('Promise.all([bob.dispose(),alice.dispose()])');
  }
}, 90_000);
