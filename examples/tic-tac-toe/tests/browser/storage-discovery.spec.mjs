import { expect, test } from 'bun:test';

import { openHostPage, registerConnectedHost } from './connectedHost.mjs';

registerConnectedHost();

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
  /*
   * 1. Try both open paths with an earlier discovery record.
   * 2. Switch accounts and check that the original work is intact.
   */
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
