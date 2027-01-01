import { expect, test } from 'bun:test';

import { openHostPage, registerConnectedHost } from './connectedHost.mjs';

registerConnectedHost();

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
      const positions = `driver.retainedPositions(${JSON.stringify(prepared.namespace)}).then(rows => rows.map(([,pushIndex]) => pushIndex))`;
      expect(await next.evaluate(positions)).toEqual(
        barrier === 'held' ? [1] : [],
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
        expect(await next.evaluate(positions)).toEqual([1]);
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
      if (restart === 'replace' && domain === 'Service') {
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
      expect(snapshot.positions.map(([, pushIndex]) => pushIndex)).toEqual([1]);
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
      expect(await next.evaluate(positions)).toEqual([1]);
    }, 45_000);
  }
}
