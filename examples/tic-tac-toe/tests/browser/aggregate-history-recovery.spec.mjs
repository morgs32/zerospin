import { expect, test } from 'bun:test';

import { openHostPage, registerConnectedHost } from './connectedHost.mjs';

registerConnectedHost();

for (const mode of ['preserve', 'reset', 'live-reset']) {
  test(`Aggregate recovers its history (${mode})`, async () => {
    await using view = await openHostPage();
    const result = await view.evaluate(`driver.checkHistory("${mode}")`);
    expect(result.mode).toBe(mode);
    const { nodeId, originalNodeId, protocol } = result;
    if (mode === 'preserve') {
      expect(nodeId).toBe(originalNodeId);
      expect(result.amount).toBe(1);
    } else {
      expect(nodeId).not.toBe(originalNodeId);
    }
    const pushes = protocol.filter(event => event.type === 'push');
    expect(pushes.at(-1)).toMatchObject({ nodeId, pushIndex: 1 });
  }, 45_000);
}
