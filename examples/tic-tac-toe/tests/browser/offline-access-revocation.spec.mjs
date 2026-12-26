import { expect, test } from 'bun:test';

import * as Bun from 'bun';

import {
  hostUrl,
  openHostPage,
  registerConnectedHost,
} from './connectedHost.mjs';

registerConnectedHost();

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
      hostUrl.href,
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

test('checks both offline disposals independently', async () => {
  await using view = await openHostPage();
  expect(await view.evaluate('driver.offlinePeer()')).toEqual({
    tickets: 2,
    retained: false,
    status: 'session-access-revoked',
  });
}, 45_000);

// Red and Blue share the account, Actor and member. Only the organization differs.
/*
 * 1. Keep Red’s pending edit on unverified refusals.
 * 2. Revoke Red and reopen Blue offline.
 */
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

  // 1 — A credential failure alone cannot authorize cleanup.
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

  // 2 — Establish Blue before revoking access to Red.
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
