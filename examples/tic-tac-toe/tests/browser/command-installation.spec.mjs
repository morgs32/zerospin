import { expect, test } from 'bun:test';

import { openHostPage, registerConnectedHost } from './connectedHost.mjs';

registerConnectedHost();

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
      const { nodeId, base } = await view.evaluate(
        `driver.${open}().then(edits=>{globalThis.edits=edits;return {nodeId:edits.prepared.nodeId,base:edits.session.store.getState().nodeState.nodeIndex}})`,
      );
      try {
        const originals = [];
        let through = 0;
        // 1 — The first delivery is held. The second is retained with its return blocked.
        for (const step of ['held', 'retained', ...order, 'third']) {
          if (step === 'held' || step === 'retained' || step === 'return') {
            const contractName =
              step === 'held' ? 'createCounter' : 'increment';
            expect(
              await view.evaluate(
                `edits.stage({session: edits.session, contractName:"${contractName}", payload:{}})`,
              ),
            ).toMatchObject({
              _tag: 'Success',
              success: { stagingOutcome: { result: originals.length + 1 } },
            });
            const pending = await view.evaluate('edits.journal.read()');
            originals.push(pending.at(-1));
            expect(pending).toEqual(originals.slice(through));
          }

          // 2 — C reaching the Node proves B's transport return was processed.
          // Hold C before retention so that B always installs separately.
          if (step === 'held' || step === 'retained') {
            await view.evaluate(`edits.wait("${step}")`);
          } else {
            await view.evaluate(`edits.release("${step}")`);
            if (step !== 'return') through++;
          }

          const indices = originals.map((_, i) => i + 1);
          expect(await view.evaluate('edits.read()')).toEqual({
            status: 'ready',
            amount: originals.length,
            uncertainHandoffs: originals.length - through,
            positions: indices.map(i =>
              i <= through ? [nodeId, base + i, i] : [null, null, null],
            ),
            journal: indices.slice(through),
            handoffs: indices,
          });
          expect(await view.evaluate('edits.journal.read()')).toEqual(
            originals.slice(through),
          );
        }
      } finally {
        await view.evaluate('edits.close()');
      }
    }, 45_000);
  }
}
