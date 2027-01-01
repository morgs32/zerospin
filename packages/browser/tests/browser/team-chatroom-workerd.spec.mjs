import { expect, test } from 'bun:test';

import * as Bun from 'bun';

import { serveTeamWorkerd } from './serveTeamWorkerd.mjs';

function openTeamView() {
  return new Bun.WebView({
    backend: {
      type: 'chrome',
      url: false,
      argv: ['--allow-insecure-localhost'],
    },
    console,
  });
}

/*
 * 1. Disconnect Bob and retain his predicted message at pushIndex 1.
 * 2. Let Alice take that ID while Bob is online but still has the original.
 * 3. Expire the first push, renew, then resolve only Bob's original as a conflict.
 * 4. Deliver a scheduled Team command to both open selections without a Node submission.
 * 5. Interrupt Bob’s recovery while Alice stays live, then recover Bob’s missing rows.
 * 6. Recover Bob from 100 to 500 with one private outcome and one pending replay.
 * 7. Remove a row at 501 before a second Node captures and after Bob captures.
 */
test('recovers the Team original, scheduled work, and a disconnected Node from 100 to 500', async () => {
  await using fixture = await serveTeamWorkerd();
  await using view = openTeamView();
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
  let recoveryDevice;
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

    // Open another Node with Bob’s identity in a separate Chromium profile.
    const reports = {
      opened: Promise.withResolvers(),
      prepared: Promise.withResolvers(),
      partial: Promise.withResolvers(),
      completed: Promise.withResolvers(),
    };
    recoveryDevice = Bun.spawn(
      [
        process.execPath,
        new URL('./team-chatroom-device.mjs', import.meta.url).pathname,
        fixture.url,
      ],
      {
        ipc: report => reports[report.phase].resolve(report),
        stderr: 'inherit',
      },
    );
    const waitForDevice = phase =>
      Promise.race([
        reports[phase].promise,
        recoveryDevice.exited.then(code => {
          throw new Error(
            'Team recovery device exited before ' + phase + ' (' + code + ')',
          );
        }),
      ]);
    const { snapshot: deviceStart } = await waitForDevice('opened');

    // 6. Bob stages against 99. Alice conflicts at 100 before Bob can push.
    await fixture.addMembers(deviceStart.aggregateIndex, 99);
    await view.evaluate(
      'Promise.all([bob, alice].map(actor => actor.readWhen(s => s.aggregateIndex===99)))',
    );
    await view.evaluate('bob.pause(true)');
    expect(
      await view.evaluate(
        `bob.stageAggregateSessionCommand({session:bob.session,contractName:"sendMessage",payload:{messageId:"msg_conflict_recovery",body:"Bob at 99",attachments:[]}})._tag`,
      ),
    ).toBe('Success');
    await view.evaluate('bob.readWhen(s => s.pushIndex===2)');
    expect(
      await view.evaluate(
        `alice.stageAggregateSessionCommand({session:alice.session,contractName:"sendMessage",payload:{messageId:"msg_conflict_recovery",body:"Alice at 100",attachments:[]}})._tag`,
      ),
    ).toBe('Success');
    const [bobAt100, aliceAt100] = await view.evaluate(
      'Promise.all([bob, alice].map(actor => actor.readWhen(s => s.aggregateIndex===100)))',
    );
    const aliceSubmissions = await view.evaluate(
      'alice.session.readSubmissions({limit:10})',
    );
    recoveryDevice.send('prepare');
    const { snapshot: heldAt100 } = await waitForDevice('prepared');
    expect(heldAt100.nodeId).not.toBe(bobAt100.nodeId);
    // Lose the no-row final at 101 and add another original while Bob stays offline.
    await view.evaluate('bob.dropNextLivePatch({ disconnect: true })');
    await view.evaluate('bob.pause(false)');
    await view.evaluate('bob.waitForDroppedPatch()');
    await view.evaluate('bob.pause(true)');
    expect(
      await view.evaluate(
        `bob.stageAggregateSessionCommand({session:bob.session,contractName:"sendMessage",payload:{messageId:"msg_pending_recovery",body:"Keep my original",attachments:[]}})._tag`,
      ),
    ).toBe('Success');
    const behind = await view.evaluate(
      'bob.readWhen(s => s.pushIndex===3 && s.synchronization==="offline" && s.messages.some(row => row.id==="msg_pending_recovery"))',
    );
    expect(behind).toMatchObject({
      aggregateIndex: 100,
      nodeId: bobAt100.nodeId,
      outcomeIndex: 1,
    });
    expect(behind.pendingEvaluations).toBeGreaterThan(0);
    expect(behind.ranges.at(-1)).toMatchObject({
      from: 100,
      through: 101,
      upserted: 0,
      deleted: 0,
      resolutions: [
        {
          nodeId: bobAt100.nodeId,
          pushIndex: 2,
          aggregateIndex: 101,
          outcome: {
            _tag: 'Failure',
            failure: { code: 'message-id-conflict' },
          },
        },
      ],
    });
    const [privateResolution] = behind.ranges.at(-1).resolutions;
    const beforeRecovery = JSON.parse(
      await view.evaluate(
        'bob.session.readSubmissions({limit:2}).then(rows => JSON.stringify(rows))',
      ),
    );
    expect(beforeRecovery).toMatchObject([
      { pushIndex: 3, outcome: null },
      { pushIndex: 2, outcome: null },
    ]);

    await view.evaluate(
      'alice.readWhen(s => s.aggregateIndex===101 && s.synchronization==="online")',
    );
    await fixture.addMembers(101, 500);
    const aliceAt500 = await view.evaluate(
      'alice.readWhen(s => s.aggregateIndex===500 && s.synchronization==="online")',
    );
    expect(aliceAt500).toMatchObject({
      nodeId: aliceAt100.nodeId,
      sockets: aliceAt100.sockets,
      closed: aliceAt100.closed,
      outcomeIndex: aliceAt100.outcomeIndex,
    });
    const aliceLive = aliceAt500.ranges.slice(aliceAt100.ranges.length);
    expect(aliceLive[0]).toMatchObject({ from: 100, through: 101 });
    expect(aliceLive.at(-1).through).toBe(500);
    expect(aliceLive.flatMap(range => range.resolutions)).toEqual([]);
    expect(aliceAt500.outcomes).toEqual(aliceAt100.outcomes);
    expect(
      await view.evaluate('alice.session.readSubmissions({limit:10})'),
    ).toEqual(aliceSubmissions);
    expect(
      await view.evaluate('bob.readWhen(s => s.synchronization==="offline")'),
    ).toMatchObject({ aggregateIndex: 100, outcomeIndex: 1 });

    await view.evaluate('bob.network("online")');
    const caughtUp = await view.evaluate(
      'bob.readWhen(s => s.aggregateIndex===500 && s.outcomeIndex===2)',
    );
    expect(caughtUp).toMatchObject({
      nodeId: bobAt100.nodeId,
      pushIndex: 3,
      pendingEvaluations: behind.pendingEvaluations + 1,
    });
    expect(caughtUp.pushes).toEqual(behind.pushes);
    const resourceRequests = caughtUp.resourceRequests.slice(
      behind.resourceRequests.length,
    );
    const pages = caughtUp.pages.slice(behind.pages.length);
    expect(resourceRequests[0]).toMatchObject({ afterIndex: 100 });
    expect(pages.length).toBeGreaterThan(1);
    expect(resourceRequests.slice(1)).toEqual(
      pages.slice(0, -1).map(page => ({ cursor: page.cursor })),
    );
    expect(pages.at(-1)).toMatchObject({ checkpoint: { aggregateIndex: 500 } });
    expect(pages.reduce((count, page) => count + page.rowCount, 0)).toBe(399);
    expect(
      caughtUp.outcomeRequests.slice(behind.outcomeRequests.length),
    ).toEqual([
      { type: 'readPushResolutions', afterPushIndex: 1, through: 500 },
    ]);
    expect(caughtUp.outcomes.slice(behind.outcomes.length)).toMatchObject([
      { through: 500, hasMore: false, resolutions: [privateResolution] },
    ]);
    expect(caughtUp.memberships.toSorted()).toEqual(
      aliceAt500.memberships.toSorted(),
    );
    expect(caughtUp.messages).toContainEqual(
      expect.objectContaining({
        id: 'msg_pending_recovery',
        senderUserId: 'user_bob',
      }),
    );
    expect(aliceAt500.messages.map(row => row.id)).not.toContain(
      'msg_pending_recovery',
    );

    // 7. The second Node has staged page one. Bob and Alice are following 500.
    recoveryDevice.send('hold');
    const { snapshot: heldPartial } = await waitForDevice('partial');
    const firstPage = heldPartial.pages.at(-1);
    expect(
      heldPartial.resourceRequests[heldAt100.resourceRequests.length],
    ).toMatchObject({
      afterIndex: 100,
    });
    expect(firstPage).toMatchObject({
      cursor: expect.objectContaining({ startedAtIndex: null }),
      stagedRecoveryMember: {
        modelName: 'membership',
        resourceId: 'mem_user_recovery_102',
        deleted: false,
      },
    });
    expect(firstPage.stagedRecoveryMember.lastIndex).toBeLessThanOrEqual(500);
    expect(heldPartial.memberships).not.toContain('user_recovery_102');
    expect(caughtUp.memberships).toContain('user_recovery_102');

    await fixture.removeFirstRecoveryMember();
    const [bobTail, aliceTail] = await view.evaluate(
      'Promise.all([bob, alice].map(actor => actor.readWhen(s => s.aggregateIndex===501)))',
    );
    for (const [tail, captured] of [
      [bobTail, caughtUp],
      [aliceTail, aliceAt500],
    ]) {
      expect(tail.ranges.at(-1)).toMatchObject({
        from: 500,
        through: 501,
        deleted: 1,
        upserted: 0,
        resolutions: [],
      });
      expect(tail.resourceRequests).toEqual(captured.resourceRequests);
      expect(tail.memberships).not.toContain('user_recovery_102');
    }

    recoveryDevice.send('release');
    const { snapshot: heldFinal, submissions: heldSubmissions } =
      await waitForDevice('completed');
    expect(heldFinal).toMatchObject({
      nodeId: heldAt100.nodeId,
      outcomeIndex: 0,
      pushIndex: 0,
    });
    const heldPages = heldFinal.pages.slice(heldAt100.pages.length);
    expect(heldPages[0]).toEqual(firstPage);
    expect(heldPages.at(-1)).toMatchObject({
      checkpoint: { aggregateIndex: 501 },
    });
    expect(heldPages).toContainEqual(
      expect.objectContaining({
        stagedRecoveryMember: {
          modelName: 'membership',
          resourceId: firstPage.stagedRecoveryMember.resourceId,
          deleted: true,
          resource: null,
          lastIndex: 501,
        },
      }),
    );
    expect(heldFinal.memberships.toSorted()).toEqual(
      aliceTail.memberships.toSorted(),
    );
    expect(heldFinal.memberships).not.toContain('user_recovery_102');
    expect(heldFinal.outcomes.slice(heldAt100.outcomes.length)).toMatchObject([
      { through: 501, hasMore: false, resolutions: [] },
    ]);
    expect(heldSubmissions).toEqual([]);
    recoveryDevice.send('finish');
    expect(await recoveryDevice.exited).toBe(0);

    await view.evaluate('bob.network("offline")');
    const offline = JSON.parse(
      await view.evaluate(
        'bob.session.readSubmissions({limit:2}).then(rows => JSON.stringify(rows))',
      ),
    );
    expect(offline).toMatchObject([
      beforeRecovery[0],
      {
        id: privateResolution.id,
        pushIndex: 2,
        outcome: privateResolution.outcome,
      },
    ]);
  } finally {
    if (recoveryDevice && recoveryDevice.exitCode === null) {
      recoveryDevice.kill();
      await recoveryDevice.exited;
    }
    await view.evaluate('Promise.all([bob.dispose(),alice.dispose()])');
  }
}, 240_000);
