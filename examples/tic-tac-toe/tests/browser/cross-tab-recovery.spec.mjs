import { expect, test } from 'bun:test';

import { openHostPage, registerConnectedHost } from './connectedHost.mjs';

registerConnectedHost();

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
      'tab.stage({session:tab.session,contractName:"createCounter",payload:{}})',
    ),
  ).toMatchObject({ _tag: 'Success' });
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
      const { prepared, base } = await writer.evaluate(
        `driver.${open}("conflict").then(edits=>{globalThis.edits=edits;return {prepared:edits.prepared,base:edits.session.store.getState().nodeState.nodeIndex}})`,
      );

      // 1 — Only the peer can deliver the original while the writer waits.
      expect(
        await writer.evaluate(
          'edits.stage({session:edits.session,contractName:"createCounter",payload:{}})',
        ),
      ).toMatchObject({
        _tag: 'Success',
        success: { stagingOutcome: { result: 1 } },
      });
      await writer.evaluate('edits.wait("held")');
      expect(await writer.evaluate('edits.read()')).toMatchObject({
        amount: 1,
        journal: [1],
        positions: [[null, null, null]],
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
          positions: [[prepared.nodeId, base + 1, 1]],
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
      // 3 — Read the retained original and final coordinates under the producer lease.
      await writer.evaluate('edits.close()');
      await peer.evaluate('edits.close()');
      expect(
        await peer.evaluate(
          `driver.retainedPositions(${JSON.stringify(prepared.namespace)}, "${domain}")`,
        ),
      ).toEqual(domain === 'Aggregate' ? [[base + 1, 1, 1]] : [[base + 1, 1]]);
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
    const { prepared, base } = await writer.evaluate(
      `driver.${open}("cross-tab").then(edits=>{globalThis.edits=edits;return {prepared:edits.prepared,base:edits.session.store.getState().nodeState.nodeIndex}})`,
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
        [prepared.nodeId, base + 1, 1],
        [null, null, null],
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
        [prepared.nodeId, base + 1, 1],
        [prepared.nodeId, base + 2, 2],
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
        [prepared.nodeId, base + 1, 1],
        [prepared.nodeId, base + 2, 2],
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
      [base + 1, 1],
      [base + 2, 2],
      [base + 3, 3],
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
