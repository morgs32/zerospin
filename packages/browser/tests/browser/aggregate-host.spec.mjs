import { expect, test } from 'bun:test';

import * as Bun from 'bun';

import {
  serveBrowserFixture,
  ticTacToeOrigin,
} from './serveBrowserFixture.mjs';

/*
 * 1. Hold A's delivery, stage B, and withhold B's transport return.
 * 2. Install A and B around that return in every possible order. C reaching
 *    the Node proves that the Session has processed B's transport return.
 * 3. Let C through and check that the same Session still converges.
 */
test('only installed Aggregate and Service deltas assign positions and clear journals', async () => {
  const html = new URL('./dist/index.html', import.meta.url);
  const url = new URL(`/@fs${html.pathname}`, ticTacToeOrigin);
  await using _server = await serveBrowserFixture(
    url,
    'Aggregate host fixture',
  );
  await using view = await openHostPage(url);
  using _deadline = setTimeout(() => view.close(), 75_000);
  for (const open of ['openAggregateEdits', 'openServiceEdits']) {
    for (const order of [
      ['return', 'first', 'second'],
      ['first', 'return', 'second'],
      ['first', 'second', 'return'],
    ]) {
      await view.evaluate(
        `driver.${open}().then(edits=>{globalThis.edits=edits})`,
      );
      try {
        // 1 — Neither delivery is allowed to install while B is submitted.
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
        const check = async () => {
          const indices = Array.from({ length: staged }, (_, i) => i + 1);
          expect(await view.evaluate('edits.read()')).toEqual({
            status: 'ready',
            amount: staged,
            uncertainHandoffs: staged - through,
            positions: indices.map(i => (i <= through ? [i, i] : [null, null])),
            journal: indices.slice(through),
            handoffs: indices,
          });
        };
        await check();

        // 2 — The next submission must never assign B's positions.
        for (const step of order) {
          if (step === 'return') {
            expect(
              await view.evaluate(
                'edits.stage({session: edits.session, contractName:"increment", payload:{}}).success.stagingOutcome.result',
              ),
            ).toBe(3);
            staged = 3;
          } else {
            through++;
          }
          await view.evaluate(`edits.release("${step}")`);
          await check();
        }
        // 3 — C was held before retention so B always installs separately.
        await view.evaluate('edits.release("third")');
        through = 3;
        await check();
      } finally {
        await view.evaluate('edits.close()');
      }
    }
  }
}, 90_000);

async function openHostPage(url) {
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
  const html = new URL('./dist/index.html', import.meta.url);
  const url = new URL(`/@fs${html.pathname}`, ticTacToeOrigin);
  await using _server = await serveBrowserFixture(
    url,
    'Aggregate host fixture',
  );
  await using slow = await openHostPage(url);
  await using fast = await openHostPage(url);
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
   * 1. Hold the first transport after retention and stage a second edit.
   * 2. Recover that edit in a peer and install its allocation in the writer.
   * 3. Force a gap on the writer and check both positions after recapture.
   */
  test(`${domain} keeps the writer's allocations through a gap after peer recovery`, async () => {
    const open = `open${domain}Edits`;
    const html = new URL('./dist/index.html', import.meta.url);
    const url = new URL(`/@fs${html.pathname}`, ticTacToeOrigin);
    await using _server = await serveBrowserFixture(
      url,
      'Aggregate host fixture',
    );
    await using writer = await openHostPage(url);
    await using peer = await openHostPage(url);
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
        'edits.stage({session:edits.session,contractName:"increment",payload:{}}).success.stagingOutcome.result',
      ),
    ).toBe(3);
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
  }, 45_000);
}

/*
 * 1. Close the only client before retention or while its first Delta is held.
 * 2. Wait for the namespace lease and inspect durable originals between workers.
 * 3. Hold the new worker's first snapshot, then install it without another edit.
 */
test('a new SharedWorker reconciles journal-only and retained originals at startup', async () => {
  const html = new URL('./dist/index.html', import.meta.url);
  const url = new URL(`/@fs${html.pathname}`, ticTacToeOrigin);
  await using _server = await serveBrowserFixture(
    url,
    'Aggregate host fixture',
  );
  for (const open of ['openAggregateEdits', 'openServiceEdits']) {
    for (const restart of ['held', 'journal', 'replace', 'resident']) {
      const barrier = restart === 'held' ? 'held' : 'journal';
      // 1 — Keep the Chromium profile alive, with only one SharedWorker client.
      await using next = await openHostPage(url);
      let prepared, workerId;
      {
        await using first = await openHostPage(url);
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
        expect(await first.evaluate('edits.read().journal')).toEqual([1]);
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
        await using rejected = await openHostPage(url);
        await rejected.evaluate(
          `driver.${open}("invalid",${input}).then(edits=>{globalThis.edits=edits;return edits.snapshot})`,
        );
        expect(
          await rejected.evaluate(
            'edits.install().then(()=>null,()=>edits.session.store.getState().failure?.code)',
          ),
        ).toBe('session-snapshot-checkpoint-conflict');
        expect(await rejected.evaluate('edits.journal.read().length')).toBe(1);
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
      expect(await next.evaluate('edits.journal.read().length')).toBe(1);
      if (restart === 'replace') {
        expect(snapshot.nodeId).not.toBe(prepared.nodeId);
        expect(snapshot.positions).toEqual([]);
        await next.evaluate('edits.install()');
        expect(await next.evaluate('edits.read()')).toMatchObject({
          amount: 0,
          handoffs: [],
          journal: [1],
        });
        await next.evaluate('edits.close()');
        expect(await next.evaluate(positions)).toEqual([]);
        continue;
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
    }
  }
}, 90_000);

test('retains a staged increment while the authoritative counter stays at zero', async () => {
  const html = new URL('./dist/index.html', import.meta.url);
  const url = new URL(`/@fs${html.pathname}`, ticTacToeOrigin);
  await using _server = await serveBrowserFixture(
    url,
    'Aggregate host fixture',
  );
  await using view = new Bun.WebView({
    backend: {
      type: 'chrome',
      url: false,
      argv: ['--allow-insecure-localhost'],
    },
    console,
  });
  using _deadline = setTimeout(() => view.close(), 75_000);
  await view.navigate(url.href);
  const { commands, resources } = await view.evaluate(
    'import("./aggregate-host.driver.js").then(driver => driver.retainIncrement())',
  );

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
}, 90_000);

/*
 * 1. Distinguish credential and HTTP errors from an authenticated Actor denial.
 * 2. Regrant in isolated Chromium profiles and in local development storage.
 * 3. Dispose one tab with another still attached and inspect only the affected files.
 * 4. Overlap two offline disposals and check cleanup with damaged discovery.
 * 5. Delay Actor answers or retirement through replacement and a login change.
 */
test('checks current Actor access and fences retired Nodes in both tabs', async () => {
  const html = new URL('./dist/index.html', import.meta.url);
  const url = new URL(`/@fs${html.pathname}`, ticTacToeOrigin);
  await using _server = await serveBrowserFixture(
    url,
    'Aggregate host fixture',
  );
  await using view = new Bun.WebView({
    backend: {
      type: 'chrome',
      url: false,
      argv: ['--allow-insecure-localhost'],
    },
    console,
  });
  using _deadline = setTimeout(() => view.close(), 75_000);
  await view.navigate(url.href);
  await using other = new Bun.WebView({
    backend: {
      type: 'chrome',
      url: false,
      argv: ['--allow-insecure-localhost'],
    },
    console,
  });
  await other.navigate(url.href);
  for (const page of [view, other]) {
    await page.evaluate(
      'import("./aggregate-host.driver.js").then(driver=>{globalThis.driver=driver})',
    );
  }
  // 1 — Only the Actor can retire this Node.
  for (const phase of ['credentials', 'http']) {
    expect(
      await view.evaluate(`driver.deniedAccess("${phase}")`),
    ).toMatchObject({ retained: true, offline: true });
  }
  for (const phase of ['socket', 'replay', 'recovery', 'interrupted']) {
    expect(await view.evaluate(`driver.deniedAccess("${phase}")`)).toEqual({
      failure: 'session-access-revoked',
      offline: 'node-offline-identity-missing',
      retained: false,
    });
  }
  // 2 — Another Bun process owns an independent Chromium profile at the same origin.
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
      const { userId, aggregateId, cleanup, ...result } = await view.evaluate(
        `driver.regrant(${development},"${id}")`,
      );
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
    device.send('regranted');
    expect(await device.exited).toBe(0);
  } finally {
    if (device.exitCode === null) device.kill();
  }
  // 3 — The live peer keeps its credentials through an outage.
  const prepared = await view.evaluate('driver.openTab()');
  const input = JSON.stringify(prepared);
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
  for (const mode of ['preserve', 'reset', 'live-reset']) {
    expect(await view.evaluate(`driver.checkHistory("${mode}")`)).toBe(mode);
  }
  expect(await view.evaluate('driver.checkIdentity()')).toMatchObject({
    independentProofs: true,
    lateProofRejected: true,
    detachedStorageUnopened: true,
  });
  // 4 — Check each disposal independently and unlink only the matching user.
  expect(await view.evaluate('driver.offlinePeer()')).toEqual({
    tickets: 2,
    retained: false,
    status: 'session-access-revoked',
  });
  expect(await view.evaluate('driver.damagedDiscovery()')).toEqual({
    storageError: 'node-discovery-incomplete',
    entryError: 'node-discovery-incomplete',
    aborted: 'node-discovery-incomplete',
    preserved: true,
    retained: false,
    journal: null,
    other: true,
  });
  // 5 — Delay either the reply or its cleanup until the new identity is usable.
  expect(await view.evaluate('driver.delayedView()')).toEqual({
    failure: 'session-access-revoked',
    initialized: false,
    retained: false,
  });
  for (const phase of ['disposal', 'open', 'lock']) {
    expect(await view.evaluate(`driver.delayedDenial("${phase}")`)).toEqual({
      retained: true,
      status: 'ready',
      staleWrite: false,
      currentWrite: true,
    });
  }
  for (const answer of ['denied', 'allowed', 'changed-user']) {
    expect(await view.evaluate(`driver.lateResponse("${answer}")`)).toEqual({
      ready: false,
      retained: true,
      replaced: answer !== 'changed-user',
      cleanup: answer !== 'changed-user',
    });
  }
}, 90_000);
