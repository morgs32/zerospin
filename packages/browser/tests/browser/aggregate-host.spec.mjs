import { afterAll, beforeAll, expect, test } from 'bun:test';

import * as Bun from 'bun';

import {
  serveBrowserFixture,
  ticTacToeOrigin,
} from './serveBrowserFixture.mjs';

const html = new URL('./dist/index.html', import.meta.url);
const url = new URL(`/@fs${html.pathname}`, ticTacToeOrigin);
let server;
beforeAll(async () => {
  server = await serveBrowserFixture(url, 'Aggregate host fixture');
}, 65_000);
afterAll(async () => server?.[Symbol.asyncDispose]());

/*
 * 1. Stage two edits while both deliveries are held.
 * 2. Move the transport return across both installs, checking the journal at each step.
 */
for (const domain of ['Aggregate', 'Service']) {
  const open = `open${domain}Edits`;
  for (const order of [
    ['return', 'first', 'second'],
    ['first', 'return', 'second'],
    ['first', 'second', 'return'],
  ]) {
    test(`${domain} assigns positions and clears journals only on installation (${order.join(', ')})`, async () => {
      await using view = await openHostPage();
      await view.evaluate(
        `driver.${open}().then(edits=>{globalThis.edits=edits})`,
      );
      try {
        // 1 — Neither delivery can install while B is submitted.
        for (const [contractName, expected] of [
          ['createCounter', 1],
          ['increment', 2],
        ]) {
          expect(
            await view.evaluate(
              `edits.stage({session: edits.session, contractName:"${contractName}", payload:{}}).success.stagingOutcome.result`,
            ),
          ).toBe(expected);
          await view.evaluate(
            `edits.wait("${expected === 1 ? 'held' : 'retained'}")`,
          );
        }
        let through = 0;
        let staged = 2;

        // 2 — C reaching the Node proves B's transport return was processed.
        // Hold C before retention so that B always installs separately.
        for (const step of ['staged', ...order, 'third']) {
          if (step === 'return') {
            expect(
              await view.evaluate(
                'edits.stage({session: edits.session, contractName:"increment", payload:{}}).success.stagingOutcome.result',
              ),
            ).toBe(3);
            staged = 3;
          } else if (step !== 'staged') {
            through++;
          }
          if (step !== 'staged') {
            await view.evaluate(`edits.release("${step}")`);
          }
          const indices = Array.from({ length: staged }, (_, i) => i + 1);
          expect(await view.evaluate('edits.read()')).toEqual({
            status: 'ready',
            amount: staged,
            uncertainHandoffs: staged - through,
            positions: indices.map(i => (i <= through ? [i, i] : [null, null])),
            journal: indices.slice(through),
            handoffs: indices,
          });
        }
      } finally {
        await view.evaluate('edits.close()');
      }
    }, 45_000);
  }
}

async function openHostPage() {
  const view = new Bun.WebView({
    backend: {
      type: 'chrome',
      url: false,
      argv: ['--allow-insecure-localhost'],
    },
    console,
  });
  await view.navigate(url.href);
  await view.evaluate(
    'import("./aggregate-host.driver.js").then(driver=>{globalThis.driver=driver})',
  );
  return view;
}

/*
 * 1. Hold the writer's first delivery and transport while its peer overflows the queue.
 * 2. Have the peer recover a new edit after overflow, then release the delivery.
 * 3. Inject a separate gap, then verify both tabs install the next ordinary edit.
 */
test('only the frozen tab recaptures on overflow and a later gap', async () => {
  await using slow = await openHostPage();
  await using fast = await openHostPage();
  const prepared = await slow.evaluate(
    'driver.openIsolationTab().then(tab=>{globalThis.tab=tab;return tab.prepared})',
  );
  expect(
    await slow.evaluate(
      'tab.stage({session:tab.session,contractName:"createCounter",payload:{}})._tag',
    ),
  ).toBe('Success');
  await slow.evaluate('tab.held');
  await fast.evaluate(
    `driver.openIsolationTab(${JSON.stringify(prepared)}).then(tab=>{globalThis.tab=tab})`,
  );

  // 1 — Each subsequent delivery fits individually,
  // but the queued edit and two disjoint pages touch 1 + 128 + 128 rows.
  for (const [index, contractName, payload] of [
    [2, 'increment', {}],
    [3, 'createCounters', { offset: 128 }],
    [4, 'createCounters', { offset: 256 }],
  ]) {
    expect(
      await fast.evaluate(
        `tab.stage({session:tab.session,contractName:"${contractName}",payload:${JSON.stringify(payload)}})._tag`,
      ),
    ).toBe('Success');
    await fast.evaluate(`tab.wait(${index})`);
  }
  expect(await fast.evaluate('tab.read()')).toEqual([257, 2]);
  expect(await slow.evaluate('tab.read()')).toEqual([1, 1]);
  expect(await slow.evaluate('tab.report()')).toEqual([
    'held',
    'fast snapshot 1',
  ]);

  // 2 — The writer still cannot submit its second command. Its peer reads
  // the journal while the writer has no live delta tail.
  expect(
    await slow.evaluate(
      'tab.stage({session:tab.session,contractName:"increment",payload:{}}).success.stagingOutcome.result',
    ),
  ).toBe(2);
  await fast.evaluate('tab.wait(5)');
  expect(await fast.evaluate('tab.read()')).toEqual([257, 3]);
  await slow.evaluate('(tab.channel.postMessage("release"),tab.wait(5))');
  expect(await slow.evaluate('tab.read()')).toEqual([257, 3]);

  // 3 — An incorrect base on a single-row delta must independently recapture,
  // then resume ordinary delivery on both tabs.
  for (const index of [6, 7]) {
    expect(
      await fast.evaluate(
        'tab.stage({session:tab.session,contractName:"increment",payload:{}})._tag',
      ),
    ).toBe('Success');
    for (const view of [fast, slow]) {
      await view.evaluate(`tab.wait(${index})`);
      expect(await view.evaluate('tab.read()')).toEqual([257, index - 2]);
    }
  }
  expect(await slow.evaluate('tab.report()')).toEqual([
    'held',
    'fast snapshot 1',
    'slow snapshot 5',
    'gap',
    'slow snapshot 6',
  ]);
  await slow.evaluate('tab.channel.postMessage("return")');
  for (const view of [fast, slow]) await view.evaluate('tab.session.dispose()');
}, 90_000);

for (const domain of ['Aggregate', 'Service']) {
  /*
   * 1. Hold the writer's handoff and optionally close its Session.
   * 2. Recover the original in a peer and install the refusal before retrying.
   * 3. Check retention and the reports from each Session independently.
   */
  for (const lifetime of ['live', 'closed']) {
    test(`${domain} recovers a conflict with a ${lifetime} originating Session`, async () => {
      const open = `open${domain}Edits`;
      await using writer = await openHostPage();
      await using peer = await openHostPage();
      const prepared = await writer.evaluate(
        `driver.${open}("conflict").then(edits=>{globalThis.edits=edits;return edits.prepared})`,
      );

      // 1 — Only the peer can deliver the original while the writer waits.
      expect(
        await writer.evaluate(
          'edits.stage({session:edits.session,contractName:"createCounter",payload:{}}).success.stagingOutcome.result',
        ),
      ).toBe(1);
      await writer.evaluate('edits.wait("held")');
      expect(await writer.evaluate('edits.read()')).toMatchObject({
        amount: 1,
        journal: [1],
        positions: [[null, null]],
        handoffs: [1],
      });
      if (lifetime === 'closed') {
        await writer.evaluate('edits.session.dispose()');
      }

      // 2 — Both live views must install the resolution before the delayed retry.
      await peer.evaluate(
        `driver.${open}("conflict",${JSON.stringify(prepared)}).then(edits=>{globalThis.edits=edits;return edits.install()})`,
      );
      await peer.evaluate('edits.wait("recoveryResolved")');
      if (lifetime === 'live') {
        await writer.evaluate('edits.wait("originResolved")');
        await writer.evaluate('edits.release("return")');
        expect(await writer.evaluate('edits.read()')).toMatchObject({
          status: 'ready',
          amount: null,
          journal: [],
          uncertainHandoffs: 0,
          positions: [[1, 1]],
        });
      }
      expect(await peer.evaluate('edits.read()')).toMatchObject({
        status: 'ready',
        amount: null,
        handoffs: [1],
        journal: [],
        positions: [],
        uncertainHandoffs: 0,
      });
      // 3 — Read the two durable entries under the producer lease.
      await writer.evaluate('edits.close()');
      await peer.evaluate('edits.close()');
      expect(
        await peer.evaluate(
          `driver.retainedPositions(${JSON.stringify(prepared.namespace)})`,
        ),
      ).toEqual([
        [1, 1], // One retained original.
        [2, null], // Its final, with no second push.
      ]);
      expect(await writer.evaluate('edits.failures')).toEqual(
        lifetime === 'live' ? ['operation-unique-conflict'] : [],
      );
      expect(await peer.evaluate('edits.failures')).toEqual([]);
    }, 45_000);
  }

  /*
   * 1. Hold the first transport after retention and stage a second edit.
   * 2. Recover that edit in a peer and install its allocation in the writer.
   * 3. Stage in the peer and force a gap on the writer.
   * 4. Reopen offline after both Sessions close and verify each retained edit once.
   */
  test(`${domain} shares offline edits through peer recovery, a gap and reopen`, async () => {
    const open = `open${domain}Edits`;
    await using writer = await openHostPage();
    await using peer = await openHostPage();
    const offline =
      'void Object.defineProperty(navigator,"onLine",{value:false,configurable:true})';
    for (const view of [writer, peer]) await view.evaluate(offline);
    const prepared = await writer.evaluate(
      `driver.${open}("cross-tab").then(edits=>{globalThis.edits=edits;return edits.prepared})`,
    );

    // 1 — Install the first allocation, keeping its transport return on hold.
    for (const index of [1, 2]) {
      expect(
        await writer.evaluate(
          'edits.stage({session:edits.session,contractName:"increment",payload:{}}).success.stagingOutcome.result',
        ),
      ).toBe(index);
      if (index === 1) {
        await writer.evaluate('edits.wait("writerFirstInstalled")');
      }
    }
    expect(await writer.evaluate('edits.read()')).toMatchObject({
      positions: [
        [1, 1],
        [null, null],
      ],
      journal: [2],
      handoffs: [1],
    });

    // 2 — Only the peer can submit the second original from shared storage.
    await peer.evaluate(
      `driver.${open}("cross-tab",${JSON.stringify(prepared)}).then(edits=>{globalThis.edits=edits;return edits.install()})`,
    );
    await writer.evaluate('edits.wait("peerOriginalInstalled")');
    expect(await writer.evaluate('edits.read()')).toMatchObject({
      amount: 2,
      positions: [
        [1, 1],
        [2, 2],
      ],
      journal: [],
      handoffs: [1, 2],
    });
    expect(await peer.evaluate('edits.read()')).toMatchObject({
      amount: 2,
      positions: [],
    });

    // 3 — The peer's own edit forces a gap only on the writer's subscription.
    expect(
      await peer.evaluate(
        `[
          edits.stage({session:edits.session,contractName:"increment",payload:{}}).success.stagingOutcome.result,
          edits.read().amount,
          edits.session.store.getState().nodeState.synchronization
        ]`,
      ),
    ).toEqual([3, 3, 'offline']);
    await writer.evaluate('edits.wait("writerSnapshotReturned")');
    expect(
      await writer.evaluate(
        'edits.session.store.getState().failure?.code ?? null',
      ),
    ).toBeNull();
    expect(await writer.evaluate('edits.read()')).toMatchObject({
      status: 'ready',
      amount: 3,
      positions: [
        [1, 1],
        [2, 2],
      ],
      uncertainHandoffs: 0,
    });
    for (const view of [writer, peer]) await view.evaluate('edits.close()');

    // 4 — Check the producer under its lease before attaching a fresh Session.
    await using reopened = await openHostPage();
    await reopened.evaluate(offline);
    expect(
      await reopened.evaluate(
        `driver.retainedPositions(${JSON.stringify(prepared.namespace)})`,
      ),
    ).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
    ]);
    await reopened.evaluate(
      `driver.${open}("cross-tab",${JSON.stringify(prepared)}).then(edits=>{globalThis.edits=edits;return edits.install()})`,
    );
    expect(await reopened.evaluate('edits.read()')).toMatchObject({
      amount: 3,
      positions: [],
      journal: [],
      handoffs: [],
    });
    expect(
      await reopened.evaluate(
        'edits.session.store.getState().nodeState.synchronization',
      ),
    ).toBe('offline');
    await reopened.evaluate('edits.close()');
  }, 45_000);
}

/*
 * 1. Close the only client before retention or while its first Delta is held.
 * 2. Wait for the namespace lease and inspect durable originals between workers.
 * 3. Hold the new worker's first snapshot, then install it without another edit.
 */
for (const domain of ['Aggregate', 'Service']) {
  const open = `open${domain}Edits`;
  for (const restart of ['held', 'journal', 'replace', 'resident']) {
    test(`${domain} preserves the original until installation after SharedWorker restart (${restart})`, async () => {
      const barrier = restart === 'held' ? 'held' : 'journal';
      // 1 — Keep the Chromium profile alive, with only one SharedWorker client.
      await using next = await openHostPage();
      let prepared, workerId, original;
      {
        await using first = await openHostPage();
        await first.evaluate(
          `driver.${open}("${barrier}").then(edits=>{globalThis.edits=edits})`,
        );
        prepared = await first.evaluate('edits.prepared');
        workerId = await first.evaluate(
          'edits.snapshot.then(view=>view.workerId)',
        );
        expect(
          await first.evaluate(
            'edits.stage({session: edits.session, contractName:"increment", payload:{}}).success.stagingOutcome.result',
          ),
        ).toBe(1);
        await first.evaluate(`edits.wait("${barrier}")`);
        original = await first.evaluate('edits.journal.read()');
        expect(original).toMatchObject([
          {
            sessionIndex: 1,
            commandName: 'increment',
            nodeId: null,
            pushIndex: null,
          },
        ]);
      }

      // 2 — Only the matching producer and Session can account for the entry.
      const input = JSON.stringify(prepared);
      const positions = `driver.retainedPositions(${JSON.stringify(prepared.namespace)})`;
      expect(await next.evaluate(positions)).toEqual(
        barrier === 'held' ? [[1, 1]] : [],
      );

      if (barrier === 'held') {
        // Reject the checkpoint after partitioning the allocation. A later
        // attachment must still be able to recover exactly the same original.
        await using rejected = await openHostPage();
        await rejected.evaluate(
          `driver.${open}("invalid",${input}).then(edits=>{globalThis.edits=edits;return edits.snapshot})`,
        );
        expect(
          await rejected.evaluate(
            'edits.install().then(()=>null,()=>edits.session.store.getState().failure?.code)',
          ),
        ).toBe('session-snapshot-checkpoint-conflict');
        expect(await rejected.evaluate('edits.journal.read()')).toEqual(
          original,
        );
        await rejected.evaluate('edits.close()');
        expect(await next.evaluate(positions)).toEqual([[1, 1]]);
      } else if (restart === 'journal') {
        // Reopen the journal-only original from previously verified discovery.
        await next.evaluate(
          'void Object.defineProperty(navigator,"onLine",{value:false,configurable:true})',
        );
      }
      // 3 — The transport return cannot retire even an already retained original.
      const snapshot = await next.evaluate(
        `driver.${open}("${restart}",${input}).then(edits=>{globalThis.edits=edits;return edits.snapshot})`,
      );
      expect(snapshot.workerId).not.toBe(workerId);
      expect(await next.evaluate('edits.journal.read()')).toEqual(original);
      if (restart === 'replace') {
        expect(snapshot.nodeId).not.toBe(prepared.nodeId);
        expect(snapshot.positions).toEqual([]);
        await next.evaluate('edits.install()');
        expect(await next.evaluate('edits.read()')).toMatchObject({
          amount: 0,
          handoffs: [],
          journal: [1],
        });
        expect(await next.evaluate('edits.journal.read()')).toEqual(original);
        await next.evaluate('edits.close()');
        expect(await next.evaluate(positions)).toEqual([]);
        return;
      }
      expect(snapshot.nodeId).toBe(prepared.nodeId);
      expect(snapshot.positions).toEqual([[1, 1]]);
      if (restart === 'resident') await next.evaluate('edits.pushed()');
      await next.evaluate('edits.install()');
      expect(await next.evaluate('edits.read()')).toEqual({
        status: 'ready',
        amount: 1,
        uncertainHandoffs: 0,
        positions: [],
        journal: [],
        handoffs: [1],
      });
      if (restart === 'journal') {
        expect(
          await next.evaluate(
            'edits.session.store.getState().nodeState.synchronization',
          ),
        ).toBe('offline');
        await next.evaluate('Reflect.deleteProperty(navigator,"onLine")');
        await next.evaluate('edits.close()');
        // A new online Session sees the shared counter without private coverage.
        const online = await next.evaluate(
          `driver.${open}("${restart}",${input}).then(edits=>{globalThis.edits=edits;return edits.snapshot})`,
        );
        expect(online.positions).toEqual([]);
        await next.evaluate('edits.install()');
        expect(
          await next.evaluate(
            'edits.session.store.getState().nodeState.synchronization',
          ),
        ).toBe('online');
        expect(await next.evaluate('edits.read()')).toMatchObject({
          amount: 1,
          handoffs: [],
          journal: [],
        });
      }
      await next.evaluate('edits.close()');
      expect(await next.evaluate(positions)).toEqual([[1, 1]]);
    }, 45_000);
  }
}

for (const [phase, failure] of [
  ['credentials', 'node-credentials-unavailable'],
  ['http', 'session-failed'],
]) {
  test(`preserves offline access on an unverified refusal from ${phase}`, async () => {
    await using view = await openHostPage();
    expect(await view.evaluate(`driver.deniedAccess("${phase}")`)).toEqual({
      failure,
      retained: true,
      offline: true,
    });
  }, 45_000);
}
for (const phase of ['socket', 'replay', 'recovery', 'interrupted']) {
  test(`revokes offline access on Actor denial during ${phase}`, async () => {
    await using view = await openHostPage();
    expect(await view.evaluate(`driver.deniedAccess("${phase}")`)).toEqual({
      failure: 'session-access-revoked',
      offline: phase === 'interrupted' ? true : 'node-offline-identity-missing',
      retained: false,
    });
  }, 45_000);
}

/*
 * 1. Hold a durable edit in a second device profile while this device sees denial.
 * 2. Restore access after cleanup and let the disconnected device resume.
 */
test('regrant resumes only the device that missed the Actor denial', async () => {
  await using view = await openHostPage();
  // 1 — Another Bun process owns an independent Chromium profile at the same origin.
  const id = crypto.randomUUID();
  const queued = Promise.withResolvers();
  const device = Bun.spawn(
    [
      process.execPath,
      new URL('./aggregate-host-device.mjs', import.meta.url).pathname,
      url.href,
      id,
    ],
    {
      ipc: message => queued.resolve(message),
      stderr: 'inherit',
    },
  );
  try {
    expect(await Promise.race([queued.promise, device.exited])).toBe('queued');
    for (const development of [false, true]) {
      const { userId, aggregateId, cleanup, commands, resources, ...result } =
        await view.evaluate(`driver.regrant(${development},"${id}")`);
      // The paused original was durable before denial, without an authoritative write.
      expect(commands).toHaveLength(1);
      const [nodeIndex, , , , pushIndex, commandName] = commands[0];
      expect({ nodeIndex, pushIndex, commandName }).toEqual({
        nodeIndex: 1,
        pushIndex: 1,
        commandName: 'increment',
      });
      expect(resources).toEqual([
        ['cnt_host', expect.anything(), expect.anything(), 0],
      ]);
      expect(result).toEqual({
        removed: true,
        settings: true,
        fresh: true,
        snapshot: true,
        resumed: true,
        registered: development,
        pushed: false,
        selection: true,
      });
      expect(cleanup).toMatchObject({
        userId,
        aggregateId,
        actorName: 'member',
        sessionName: 'counter',
        systemName: 'hostVerification',
        aggregateName: 'account',
      });
    }
    // 2 — Only the device that missed denial still owns its queued edit.
    device.send('regranted');
    expect(await device.exited).toBe(0);
  } finally {
    if (device.exitCode === null) device.kill();
  }
}, 90_000);

/*
 * 1. Keep the peer open while disposal cannot verify access.
 * 2. Reopen and repeat with a definitive denial for the same Node.
 */
test('a peer survives an outage and loses only the revoked Node on disposal', async () => {
  await using view = await openHostPage();
  await using other = await openHostPage();
  const prepared = await view.evaluate('driver.openTab()');
  const input = JSON.stringify(prepared);
  // 1 — Both tabs share the selected Node.
  await other.evaluate(`driver.openTab(${input})`);
  expect(
    await view.evaluate(
      `driver.disposeTab(${input},'session-access-unavailable')`,
    ),
  ).toMatchObject({
    retained: true,
    old: 'pending',
    file: true,
    otherFile: true,
    selection: true,
  });
  expect(await other.evaluate('driver.readTab()')).toMatchObject({
    status: 'ready',
    nodeId: prepared.nodeId,
  });
  // 2 — Revocation must reach the still-open peer.
  await view.evaluate(`driver.openTab(${input})`);
  expect(
    await view.evaluate(`driver.disposeTab(${input},'session-access-revoked')`),
  ).toEqual({
    retained: false,
    old: null,
    fresh: 'fresh',
    selection: true,
    lateWrite: false,
    file: false,
    otherFile: true,
  });
  expect(await other.evaluate('driver.readTab()')).toMatchObject({
    status: 'failed',
    failure: 'session-access-revoked',
  });
}, 45_000);

for (const mode of ['preserve', 'reset', 'live-reset']) {
  test(`Aggregate recovers its history (${mode})`, async () => {
    await using view = await openHostPage();
    expect(await view.evaluate(`driver.checkHistory("${mode}")`)).toBe(mode);
  }, 45_000);
}
for (const domain of ['Aggregate', 'Service']) {
  test(`${domain} isolates proofs and rejects late and detached identities`, async () => {
    await using view = await openHostPage();
    expect(
      await view.evaluate(`driver.check${domain}Identity()`),
    ).toMatchObject({
      independentProofs: true,
      lateProofRejected: true,
      detachedStorageUnopened: true,
    });
  }, 45_000);
}

test('checks both offline disposals independently', async () => {
  await using view = await openHostPage();
  expect(await view.evaluate('driver.offlinePeer()')).toEqual({
    tickets: 2,
    retained: false,
    status: 'session-access-revoked',
  });
}, 45_000);

test('unlinks only the matching user despite damaged discovery', async () => {
  await using view = await openHostPage();
  expect(await view.evaluate('driver.damagedDiscovery()')).toEqual({
    storageError: 'node-discovery-incomplete',
    invalidProducer: 'node-discovery-incomplete',
    entryError: 'node-discovery-incomplete',
    aborted: 'node-discovery-incomplete',
    preserved: true,
    retained: false,
    journal: null,
    other: true,
  });
}, 45_000);

test('refuses a delayed view after denial', async () => {
  await using view = await openHostPage();
  expect(await view.evaluate('driver.delayedView()')).toEqual({
    failure: 'session-access-revoked',
    initialized: false,
    retained: false,
  });
}, 45_000);

for (const phase of ['disposal', 'open', 'lock']) {
  test(`fences a stale write when denial is delayed during ${phase}`, async () => {
    await using view = await openHostPage();
    expect(await view.evaluate(`driver.delayedDenial("${phase}")`)).toEqual({
      retained: true,
      status: 'ready',
      staleWrite: false,
      currentWrite: true,
    });
  }, 45_000);
}
for (const answer of ['denied', 'allowed', 'changed-user']) {
  test(`fences a late Actor answer (${answer})`, async () => {
    await using view = await openHostPage();
    expect(await view.evaluate(`driver.lateResponse("${answer}")`)).toEqual({
      ready: false,
      retained: true,
      replaced: answer !== 'changed-user',
      cleanup: answer !== 'changed-user',
    });
  }, 45_000);
}

test('two Team Actors restore their own sendMessage@2 sender offline and reconnect', async () => {
  await using view = await openHostPage();
  const apiUrl =
    'https://plan283-production-team-' + crypto.randomUUID() + '.invalid';
  for (const [actor, sender] of [
    ['member', 'user_alice'],
    ['moderator', 'user_bob'],
  ]) {
    const open = offline =>
      view.evaluate(
        `driver.openTeamChat("${actor}", "${apiUrl}", ${offline}).then(team => {globalThis.team = team; return team.read()})`,
      );
    const { nodeId } = await open(false);
    await view.evaluate('team.session.dispose()');
    expect(await open(true)).toEqual({
      nodeId,
      senders: [],
      pushIndex: 0,
      outcomeIndex: 0,
      pending: 0,
    });

    for (const value of [JSON.stringify(sender), '"user_other"', 'undefined']) {
      expect(
        await view.evaluate(
          `team.stage({ session: team.session, contractName: "sendMessage", payload: { messageId: "msg_hello", body: "Hello!", attachments: [], senderUserId: ${value} }}).failure.code`,
        ),
      ).toBe('session-protected-payload-field');
    }
    expect(await view.evaluate('team.read()')).toEqual({
      nodeId,
      senders: [],
      pushIndex: 0,
      outcomeIndex: 0,
      pending: 0,
    });
    expect(
      await view.evaluate(
        'team.stage({ session: team.session, contractName: "sendMessage", payload: { messageId: "msg_hello", body: "Hello!", attachments: [] }}).success.payload.senderUserId',
      ),
    ).toBe(sender);
    await view.evaluate('team.waitForRetention()');
    expect(await view.evaluate('team.read()')).toEqual({
      nodeId,
      senders: [sender],
      pushIndex: 1,
      outcomeIndex: 0,
      pending: 0,
    });
    await view.evaluate('team.session.dispose()');

    await open(false);
    await view.evaluate('team.waitForOutcome()');
    expect(await view.evaluate('team.read()')).toEqual({
      nodeId,
      senders: [sender],
      pushIndex: 1,
      outcomeIndex: 1,
      pending: 0,
    });
    await view.evaluate('team.session.dispose()');
  }
}, 45_000);

test('Team role and selection changes preserve pending work while another organization gets its own producer', async () => {
  await using view = await openHostPage();
  const url =
    'https://plan283-production-team-' + crypto.randomUUID() + '.invalid';
  await view.evaluate(
    `void (globalThis.account = driver.observeHostRecovery("${url}"))`,
  );
  const open = (offline, assertion) =>
    view.evaluate(
      `driver.openTeamChat('moderator', "${url}", ${offline}, "${assertion}").then(team => { globalThis.team = team; return team.read() })`,
    );
  try {
    const { nodeId } = await open(false, 'bob-moderator');
    await view.evaluate('team.session.dispose()');
    expect((await open(false, 'editor')).nodeId).toBe(nodeId);
    await view.evaluate('team.session.dispose()');
    await open(true, 'editor');
    expect(
      await view.evaluate(
        'team.stage({ session: team.session, contractName: "sendMessage", payload: { messageId: "msg_pending", body: "Saved!", attachments: [] }}).success.payload.senderUserId',
      ),
    ).toBe('user_bob');
    await view.evaluate('team.waitForRetention()');
    await view.evaluate('team.session.dispose()');

    const next = await open(false, 'newOrg');
    expect(next.nodeId).not.toBe(nodeId);
    expect(next.senders).toEqual([]);
    expect(next.pushIndex).toBe(0);
    expect(next.outcomeIndex).toBe(0);
    await view.evaluate('team.session.dispose()');
    await open(false, 'selected');
    await view.evaluate('team.waitForOutcome()');
    expect(await view.evaluate('team.read()')).toEqual({
      nodeId,
      senders: ['user_bob'],
      pushIndex: 1,
      outcomeIndex: 1,
      pending: 0,
    });
    await view.evaluate('team.session.dispose()');
    await view.evaluate(
      'account.waitFor(() => account.events.filter(event => event.type === "resume").length === 4)',
    );
    expect(
      await view.evaluate(
        'account.events.filter(event => event.type === "snapshot").length',
      ),
    ).toBe(3);
  } finally {
    await view.evaluate('account.close()');
  }
}, 45_000);

test('local accounts partition cached Team work independently of the authenticated chatUserId', async () => {
  await using view = await openHostPage();
  const url =
    'https://plan283-production-team-' + crypto.randomUUID() + '.invalid';
  const open = (account, offline) =>
    view.evaluate(
      `driver.openTeamChat('member', "${url}", ${offline}, undefined, "${account}").then(team => { globalThis.team = team; return team.read() })`,
    );
  const { nodeId } = await open('local-a', false);
  await view.evaluate('team.session.dispose()');
  expect((await open('local-a', true)).nodeId).toBe(nodeId);
  expect(
    await view.evaluate(
      'team.stage({ session: team.session, contractName: "sendMessage", payload: { messageId: "msg_a", body: "Hello!", attachments: [] }}).success.payload.senderUserId',
    ),
  ).toBe('user_alice');
  await view.evaluate('team.waitForRetention()');
  await view.evaluate('team.session.dispose()');

  const other = await open('local-b', false);
  expect(other.nodeId).not.toBe(nodeId);
  expect(other.senders).toEqual([]);
  expect(other.pushIndex).toBe(0);
  await view.evaluate('team.session.dispose()');

  // Switching the selected account clears offline references. Reauthenticate
  // to find the original producer and submit its still-pending command.
  const restored = await open('local-a', false);
  expect(restored.nodeId).toBe(nodeId);
  expect(restored.senders).toEqual(['user_alice']);
  await view.evaluate('team.waitForOutcome()');
  expect(await view.evaluate('team.read()')).toEqual({
    nodeId,
    senders: ['user_alice'],
    pushIndex: 1,
    outcomeIndex: 1,
    pending: 0,
  });
  await view.evaluate('team.session.dispose()');
}, 45_000);

test('Team identity requires proof of open before requesting its snapshot', async () => {
  await using view = await openHostPage();
  const url =
    'https://plan283-production-team-' + crypto.randomUUID() + '.invalid';
  await view.evaluate(
    `void (globalThis.account = driver.observeHostRecovery("${url}"))`,
  );
  try {
    expect(
      await view.evaluate(
        `driver.openTeamChat('moderator', "${url}", false, 'missing-proof').then(team => team.session.dispose(), error => error.code)`,
      ),
    ).toBe('session-identity-binding-invalid');
    expect(
      await view.evaluate(
        'account.events.some(event => event.type === "snapshot")',
      ),
    ).toBe(false);
  } finally {
    await view.evaluate('account.close()');
  }
}, 45_000);

for (const {
  name,
  initial = 'expiring',
  next = 'renewed',
  failure,
  pushes = 2,
  expiredTickets = 0,
} of [
  { name: 'a racing expiry challenge' },
  { name: 'idle expiry', initial: 'idle', pushes: 1 },
  {
    name: 'a repeated credential and failed page resumes',
    next: 'expiring',
    failure: 'session-access-expired',
    expiredTickets: 2,
  },
  {
    name: 'a credential outage',
    next: 'unavailable',
    failure: 'node-credentials-unavailable',
  },
]) {
  /*
   * 1. Open once and stage one original across expiry.
   * 2. Keep the prediction through failed renewals.
   * 3. Check the socket positions, installed outcome and proof used on disposal.
   */
  test(`Team push keeps its position across ${name}`, async () => {
    await using view = await openHostPage();
    const url =
      'https://plan283-production-team-expiry-' +
      crypto.randomUUID() +
      '.invalid';
    await view.evaluate(
      `void (globalThis.account = driver.observeHostRecovery("${url}"))`,
    );

    // 1 — Only the idle writer knows its deadline has passed before staging.
    try {
      const { nodeId } = await view.evaluate(
        `driver.openTeamChat('moderator', "${url}", false, "${initial}").then(team => { globalThis.team = team; return team.read() })`,
      );
      await view.evaluate(`team.setCredentialResponse("${next}")`);
      if (initial === 'idle') {
        await view.evaluate('team.expireWhileIdle()');
        expect(await view.evaluate('account.waitForResumes(1)')).toBe(1);
        expect(
          await view.evaluate(
            'account.events.filter(event => event.type === "renewed-ticket")',
          ),
        ).toEqual([]);
      }
      expect(
        await view.evaluate(
          'team.stage({ session: team.session, contractName: "sendMessage", payload: { messageId: "msg_renew", body: "Renew!", attachments: [] }}).success.payload.senderUserId',
        ),
      ).toBe('user_bob');

      // 2 — A page resume can itself fail. Keep the same live Session throughout.
      if (failure) {
        await view.evaluate(`team.waitForRenewalFailure("${failure}")`);
        if (failure === 'session-access-expired') {
          await view.evaluate('team.setCredentialResponse("unavailable")');
          await view.evaluate('window.dispatchEvent(new Event("online"))');
          await view.evaluate(
            'team.waitForRenewalFailure("node-credentials-unavailable")',
          );
          await view.evaluate('team.setCredentialResponse("expiring")');
          await view.evaluate('window.dispatchEvent(new Event("online"))');
          await view.evaluate(
            'team.waitForRenewalFailure("session-access-expired")',
          );
        }
        expect(await view.evaluate('team.read()')).toMatchObject({
          nodeId,
          senders: ['user_bob'],
          pushIndex: 1,
          outcomeIndex: 0,
        });
        await view.evaluate('team.setCredentialResponse("renewed")');
        if (failure === 'session-access-expired') {
          await view.evaluate('window.dispatchEvent(new Event("online"))');
        }
      }

      // 3 — The SharedWorker broadcasts socket observations independently of SQLite delivery.
      await view.evaluate('team.waitForOutcome()');
      await view.evaluate(
        `account.waitFor(() => account.events.filter(event => event.type === "push").length >= ${pushes})`,
      );
      const events = await view.evaluate('account.events');
      const observed = type => events.filter(event => event.type === type);
      expect(observed('session-opened')).toHaveLength(1);
      expect(
        observed('push').map(event => [event.nodeId, event.pushIndex]),
      ).toEqual(Array.from({ length: pushes }, () => [nodeId, 1]));
      expect(observed('renewed-ticket')).toHaveLength(1);
      expect(observed('session-access-expired')).toHaveLength(expiredTickets);
      expect(await view.evaluate('team.read()')).toEqual({
        nodeId,
        senders: ['user_bob'],
        pushIndex: 1,
        outcomeIndex: 1,
        pending: 0,
      });
      await view.evaluate('team.session.dispose()');
      await view.evaluate(
        'account.waitFor(() => account.events.filter(event => event.type === "renewed-ticket").length >= 2)',
      );
      expect(
        await view.evaluate(
          'account.events.filter(event => event.type === "renewed-proof").length',
        ),
      ).toBe(1);
    } finally {
      await view.evaluate('account.close()');
    }
  }, 45_000);
}

test('Service can read and stage after idle expiry until a later credential arrives', async () => {
  await using view = await openHostPage();
  await view.evaluate(
    `void(globalThis.url="https://plan283-production-idle-${crypto.randomUUID()}.invalid",globalThis.observer=driver.observeHostRecovery(url))`,
  );
  const { nodeId } = await view.evaluate(
    'driver.openServiceCounter(url,"account","red",false,4102444800000,crypto.randomUUID()).then(client=>{globalThis.client=client;return client.read()})',
  );
  try {
    await view.evaluate('client.expireWhileIdle()');
    expect(await view.evaluate('client.amount()')).toBe(0);
    await view.evaluate(
      'void client.stage({session:client.session,contractName:"increment",payload:{}})',
    );
    await view.evaluate('client.waitForExpiry()');
    expect(await view.evaluate('client.amount()')).toBe(1);
    expect(
      await view.evaluate('observer.events.filter(e=>e.type==="push")'),
    ).toHaveLength(0);
    await view.evaluate(
      '(client.renew(4102444860000),window.dispatchEvent(new Event("online")))',
    );
    await view.evaluate('client.waitForOutcome()');
    expect(await view.evaluate('client.read()')).toEqual({
      nodeId,
      pushIndex: 1,
      outcomeIndex: 1,
    });
    expect(
      await view.evaluate(
        'observer.events.filter(e=>e.type==="session-opened")',
      ),
    ).toHaveLength(1);
  } finally {
    await view.evaluate('(observer.close(),client.session.dispose())');
  }
}, 45_000);

for (const {
  family,
  open,
  offline,
  renew,
  command,
  author,
  read,
  original,
  updated,
} of [
  {
    family: 'Aggregate',
    open: 'driver.openTeamChat("moderator", url, false, "expiring")',
    offline: 'driver.openTeamChat("moderator", url, true)',
    renew: 'client.setCredentialResponse("renewed")',
    command:
      '{ contractName: "sendMessage", payload: { messageId: "msg_lost", body: "Hello", attachments: [] } }',
    author: { senderUserId: 'user_bob' },
    read: 'client.read().senders',
    original: [],
    updated: ['user_bob'],
  },
  {
    family: 'Service',
    open: 'driver.openServiceCounter(url, "a", "red", false, 4102444800000)',
    offline: 'driver.openServiceCounter(url, "a", "red", true)',
    renew: 'client.renew(4102444860000)',
    command: '{ contractName: "increment", payload: {} }',
    author: { authorId: 'alice' },
    read: 'client.amount()',
    original: 0,
    updated: 1,
  },
]) {
  test(`${family} rolls back an individual guard refusal and keeps the Node offline`, async () => {
    await using view = await openHostPage();
    await view.evaluate(
      `void (globalThis.url = "https://plan283-production-guard-${crypto.randomUUID()}.invalid")`,
    );
    const { nodeId } = await view.evaluate(
      `${open}.then(client => {globalThis.client = client; return client.read()})`,
    );
    await view.evaluate(
      `void client.stage({session:client.session,...${command}})`,
    );
    await view.evaluate('client.waitForOutcome()');
    await view.evaluate('client.session.dispose()');
    const saved = await view.evaluate(
      `${offline}.then(client => {globalThis.client = client; return client.read()})`,
    );
    expect(saved).toMatchObject({ nodeId, pushIndex: 1, outcomeIndex: 1 });
    expect(await view.evaluate(read)).toEqual(original);
    await view.evaluate('client.session.dispose()');
  }, 45_000);

  test(`${family} recovers private resolution after renewal and a lost admission reply`, async () => {
    await using view = await openHostPage();
    await view.evaluate(
      `void (globalThis.url = "https://plan283-production-lost-${crypto.randomUUID()}.invalid", globalThis.account = driver.observeHostRecovery(url))`,
    );
    const { nodeId } = await view.evaluate(
      `${open}.then(client => {globalThis.client = client; return client.read()})`,
    );
    try {
      await view.evaluate(renew);
      await view.evaluate(
        `void client.stage({ session: client.session, ...${command} })`,
      );
      await view.evaluate(
        'account.waitFor(() => account.events.some(event => event.type === "replayed-outcome"))',
      );
      await view.evaluate('client.waitForOutcome()');
      const events = await view.evaluate('account.events');
      const observed = type => events.filter(event => event.type === type);
      expect(observed('session-opened')).toHaveLength(1);
      const pushes = observed('push');
      expect(pushes).toEqual([pushes[0], pushes[0]]);
      expect(JSON.parse(pushes[0].payload)).toMatchObject(author);
      const replay = observed('replayed-outcome');
      expect(replay).toHaveLength(1);
      expect(replay[0]).toMatchObject({
        nodeId,
        pushIndex: 1,
        outcomeIndex: 0,
        commandId: expect.any(String),
      });
      expect(await view.evaluate(read)).toEqual(updated);
      expect(observed('admitted')).toEqual([
        {
          ...pushes[0],
          nodeId,
          pushIndex: 1,
          type: 'admitted',
          commandId: replay[0].commandId,
          role: 'editor',
        },
      ]);
      expect(await view.evaluate('client.read()')).toMatchObject({
        nodeId,
        pushIndex: 1,
        outcomeIndex: 1,
      });
    } finally {
      await view.evaluate('(account.close(), client.session.dispose())');
    }
  }, 45_000);
}

for (const { name, mode, id } of [
  {
    name: 'repaired producer at ticket renewal',
    mode: 'corrupt-producer',
    id: 'deny-after-repair-',
  },
  {
    name: 'successor history at snapshot',
    mode: 'reset',
    id: 'deny-successor-',
  },
]) {
  test(`Service retires the ${name} on a current denial`, async () => {
    await using view = await openHostPage();
    await view.evaluate(
      `driver.serviceAfterRepair("${mode}", "${id}"+crypto.randomUUID()).then(client=>void(globalThis.client=client))`,
    );
    await expect(view.evaluate('client.session.initialize()')).rejects.toThrow(
      'session-access-revoked',
    );
    await view.evaluate('client.session.dispose()');
    expect(await view.evaluate('client.find()')).toBe(
      'node-offline-identity-missing',
    );
  }, 45_000);
}

test('Service keeps a verified successor history when denial arrives for its predecessor', async () => {
  await using view = await openHostPage();
  const key = await view.evaluate(
    'driver.serviceAfterRepair("reset", crypto.randomUUID()).then(client=>{globalThis.client=client;return client.key})',
  );
  await view.evaluate('client.session.initialize().then(()=>undefined)');
  await view.evaluate('client.denyOriginal()');
  expect(await view.evaluate('client.find()')).toBe(key);
  await view.evaluate('client.session.dispose()');
}, 45_000);

test('Service checks access on disposal and fences a late denial after regrant', async () => {
  await using view = await openHostPage();
  await view.evaluate(
    `void(globalThis.url="https://plan283-production-access-service-${crypto.randomUUID()}.invalid")`,
  );
  const open = 'driver.openServiceCounter(url,"account","red",false)';
  const before = await view.evaluate(
    `${open}.then(initial=>{globalThis.initial=initial;return initial.read()})`,
  );
  await view.evaluate(
    'void(globalThis.observer=driver.observeHostRecovery(url),driver.setHostTicketsHeld(url,true))',
  );
  const wait = type =>
    view.evaluate(
      `observer.waitFor(()=>observer.events.some(e=>e.type==="${type}"))`,
    );
  try {
    await wait('tickets-held');
    await view.evaluate(
      'driver.setAccess({request:{apiUrl:url}},"session-access-revoked")',
    );
    await view.evaluate(
      `void(globalThis.opening=${open}.then(()=>null, error=>error.code))`,
    );
    await wait('answer-held');
    await view.evaluate(
      'void(globalThis.retired=driver.observeServiceRetirement())',
    );
    await view.evaluate('initial.session.dispose()');
    const key = await view.evaluate('retired');
    await view.evaluate('driver.setAccess({request:{apiUrl:url}})');
    // A Window missed cleanup and another Window has already advanced.
    const stale = `service:${key}:${before.nodeId}:sesn_lost:1`;
    const newer = `service:${key}.1:${before.nodeId}:sesn_new:1`;
    await view.evaluate(
      `(localStorage.setItem("${stale}","old"),localStorage.setItem("${newer}","new"))`,
    );
    const after = await view.evaluate(
      `${open}.then(fresh=>{globalThis.fresh=fresh;return fresh.read()})`,
    );
    expect(after.nodeId).not.toBe(before.nodeId);
    await view.evaluate('driver.setHostTicketsHeld(url,false)');
    expect(await view.evaluate('opening')).toBe('session-access-revoked');
    expect(
      await view.evaluate(
        `[localStorage.getItem("${stale}"),localStorage.getItem("${newer}")]`,
      ),
    ).toEqual([null, 'new']);
    expect(
      await view.evaluate(
        'driver.openServiceCounter(url,"account","red",true).then(offline=>{globalThis.offline=offline;return offline.read()})',
      ),
    ).toEqual(after);
    expect(
      await view.evaluate(
        'observer.events.filter(e=>e.type==="session-opened").length',
      ),
    ).toBe(2);
    await view.evaluate('offline.session.dispose()');
    await view.evaluate('fresh.session.dispose()');
  } finally {
    await view.evaluate(
      '(driver.setHostTicketsHeld(url,false),observer.close())',
    );
  }
}, 45_000);

// Red and Blue share the account, Actor and member. Only the organization differs.
test('Service retires only the denied organization and cannot revive its offline edit', async () => {
  await using view = await openHostPage();
  const url =
    'https://plan283-production-access-service-' +
    crypto.randomUUID() +
    '.invalid';
  const open = (organization, offline = false) =>
    view.evaluate(
      `driver.openServiceCounter("${url}", "account", "${organization}", ${offline}).then(counter => {globalThis.counter = counter; return counter.read()})`,
    );
  const access = (code = '') =>
    view.evaluate(`driver.setAccess({request:{apiUrl:"${url}"}}, "${code}")`);
  const red = await open('red');
  await view.evaluate('counter.session.dispose()');
  await open('red', true);
  await view.evaluate(
    'void counter.stage({session:counter.session,contractName:"increment",payload:{}})',
  );
  await view.evaluate('counter.waitForRetention()');
  await view.evaluate('counter.session.dispose()');
  for (const code of [
    'authentication-credentials-invalid',
    'session-access-unavailable',
  ]) {
    await access(code);
    await expect(open('red')).rejects.toThrow(code);
    await access();
    expect(await open('red', true)).toEqual({ ...red, pushIndex: 1 });
    await view.evaluate('counter.session.dispose()');
  }
  const blue = await open('blue');
  await view.evaluate('counter.session.dispose()');
  await access('session-access-revoked');
  await expect(open('red')).rejects.toThrow('session-access-revoked');
  await access();
  expect(await open('blue', true)).toEqual(blue);
  await view.evaluate('counter.session.dispose()');
  const fresh = await open('red');
  expect(fresh.nodeId).not.toBe(red.nodeId);
  expect(fresh.pushIndex).toBe(0);
  await view.evaluate('counter.session.dispose()');
}, 45_000);

test('Service restores the original author and pending push after organization and account switches', async () => {
  await using view = await openHostPage();
  const url = 'https://plan283-production-' + crypto.randomUUID() + '.invalid';
  const open = (account, organization, offline = false) =>
    view.evaluate(
      `driver.openServiceCounter("${url}", "${account}", "${organization}", ${offline}).then(counter => {globalThis.counter = counter; return counter.read()})`,
    );
  const { nodeId } = await open('a', 'red');
  await view.evaluate('counter.session.dispose()');
  expect((await open('a', 'red', true)).nodeId).toBe(nodeId);
  expect(
    await view.evaluate(
      'JSON.parse(counter.stage({session: counter.session,contractName:"increment",payload:{}}).success.payload).authorId',
    ),
  ).toBe('alice');
  await view.evaluate('counter.waitForRetention()');
  await view.evaluate('counter.session.dispose()');

  for (const [account, organization] of [
    ['a', 'blue'],
    ['b', 'red'],
  ]) {
    const other = await open(account, organization);
    expect(other.nodeId).not.toBe(nodeId);
    expect(other.pushIndex).toBe(0);
    await view.evaluate('counter.session.dispose()');
  }
  await open('a', 'red');
  await view.evaluate('counter.waitForOutcome()');
  expect(await view.evaluate('counter.read()')).toEqual({
    nodeId,
    pushIndex: 1,
    outcomeIndex: 1,
  });
  await view.evaluate('counter.session.dispose()');
}, 45_000);

for (const { name, previous, open, switchAccount } of [
  {
    name: 'unbound Aggregate',
    previous: 'driver.previousCounter(url, "alice")',
    open: offline => `driver.openAggregateCounter(url,"alice",${offline})`,
    switchAccount: 'driver.openAggregateCounter(url,"bob",false)',
  },
  {
    name: 'Aggregate with a declared identity but no verified author',
    previous: 'driver.previousCounter(url, "alice", true)',
    open: offline => `driver.openAggregateCounter(url,"alice",${offline})`,
    switchAccount: 'driver.openAggregateCounter(url,"bob",false)',
  },
  {
    name: 'protected Team',
    previous: 'driver.previousTeam(url)',
    open: offline => `driver.openTeamChat("member",url,${offline})`,
    switchAccount: 'driver.openTeamChat("member",url,false,undefined,"bob")',
  },
  {
    name: 'unbound Service',
    previous: 'driver.previousService(url,"alice")',
    open: offline => `driver.openServiceCounter(url,"alice","red",${offline})`,
    switchAccount: 'driver.openServiceCounter(url,"bob","red",false)',
  },
]) {
  test(`${name} discovery preserves earlier work and reports the upgrade prerequisite`, async () => {
    await using view = await openHostPage();
    await view.evaluate(
      'void(globalThis.url = "https://plan283-production-"+crypto.randomUUID()+".invalid")',
    );
    await view.evaluate(
      `${previous}.then(saved=>void(globalThis.saved=saved))`,
    );
    const before = await view.evaluate('saved.inspect()');
    expect(before.commands).toHaveLength(1);
    expect(before.journal).toBe('pending');
    const stores =
      'indexedDB.databases().then(dbs=>dbs.map(db=>db.name).sort())';
    const databases = await view.evaluate(stores);

    // 1 — Neither an online open nor an offline retry may start another producer.
    for (const offline of [false, true]) {
      expect(
        await view.evaluate(
          `${open(offline)}.then(client=>client.session.dispose().then(()=>null), error=>error.code)`,
        ),
      ).toBe('node-storage-upgrade-identity-required');
      expect(await view.evaluate('saved.reference()')).toBe(
        await view.evaluate('saved.key'),
      );
      expect(await view.evaluate(stores)).toEqual(databases);
      expect(await view.evaluate('saved.inspect()')).toEqual(before);
    }

    // 2 — A different account gets its own producer. Its login clears only references.
    const switched = await view.evaluate(`${switchAccount}.then(async client=>{
      const {nodeId,pushIndex} = client.session.store.getState().nodeState;
      await client.session.dispose();
      return {nodeId,pushIndex};
    })`);
    expect(switched.nodeId).not.toBe('node_prior');
    expect(switched.pushIndex).toBe(0);
    expect(
      await view.evaluate(
        'saved.reference().then(reference => reference === undefined)',
      ),
    ).toBe(true);
    expect(await view.evaluate('saved.inspect()')).toEqual(before);
  }, 45_000);
}

test('Aggregate discovery preserves an interrupted deletion at the earlier lock', async () => {
  await using view = await openHostPage();
  await view.evaluate(
    'void(globalThis.url = "https://plan283-production-"+crypto.randomUUID()+".invalid")',
  );
  await view.evaluate(
    'driver.previousCounterCleanup(url, "alice").then(read=>void(globalThis.cleanup=read))',
  );
  const before = await view.evaluate('cleanup()');
  expect(
    await view.evaluate(
      'driver.openAggregateCounter(url,"alice",false).then(client=>client.session.dispose().then(()=>null), error=>error.code)',
    ),
  ).toBe('node-discovery-incomplete');
  expect(await view.evaluate('cleanup()')).toEqual(before);
}, 45_000);

test('Service restores a verified producer from discovery without a separate account field', async () => {
  await using view = await openHostPage();
  expect(
    await view.evaluate('driver.restoreServiceDiscovery("verified")'),
  ).toEqual({
    sameProducer: true,
    pushIndex: 1,
    unchanged: true,
  });
}, 45_000);

for (const damage of ['reference', 'identity']) {
  test(`Service rejects another offline ${damage} without changing storage`, async () => {
    await using view = await openHostPage();
    expect(
      await view.evaluate(`driver.restoreServiceDiscovery("${damage}")`),
    ).toEqual({
      failure: 'node-offline-identity-missing',
      unchanged: true,
    });
  }, 45_000);
}
