import { expect, test } from 'bun:test';

import { openHostPage, registerConnectedHost } from './connectedHost.mjs';

registerConnectedHost();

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
      const attempts = observed('push');
      expect(attempts[0]).toMatchObject({ nodeId, pushIndex: 1 });
      expect(attempts).toEqual(Array(pushes).fill(attempts[0]));
      expect(
        events
          .map(event => event.type)
          .filter(type => type === 'push' || type === 'renewed-ticket'),
      ).toEqual(
        initial === 'idle'
          ? ['renewed-ticket', 'push']
          : ['push', 'renewed-ticket', 'push'],
      );
      expect(observed('renewed-proof')).toHaveLength(0);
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
          'account.events.filter(event => event.type.startsWith("renewed-")).map(event => event.type)',
        ),
      ).toEqual(['renewed-ticket', 'renewed-proof', 'renewed-ticket']);
    } finally {
      await view.evaluate('account.close()');
    }
  }, 45_000);
}

/*
 * 1. Stage locally while the idle Service credential is expired.
 * 2. Resume with a later deadline and install the pending command.
 * 3. Dispose with the renewed proof.
 */
test('Service can read and stage after idle expiry until a later credential arrives', async () => {
  await using view = await openHostPage();
  await view.evaluate(
    `void(globalThis.url="https://plan283-production-idle-${crypto.randomUUID()}.invalid",globalThis.observer=driver.observeHostRecovery(url))`,
  );
  const { nodeId } = await view.evaluate(
    'driver.openServiceCounter(url,"account","red",false,4102444800000,crypto.randomUUID()).then(client=>{globalThis.client=client;return client.read()})',
  );
  try {
    // 1 — An expired credential still permits a local prediction.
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

    // 2 — Only the renewed credential permits the first push.
    await view.evaluate(
      '(client.renew(4102444860000),window.dispatchEvent(new Event("online")))',
    );
    await view.evaluate('client.waitForOutcome()');
    expect(await view.evaluate('client.read()')).toEqual({
      nodeId,
      pushIndex: 1,
      outcomeIndex: 1,
    });
    await view.evaluate(
      'observer.waitFor(() => observer.events.some(e => e.type === "push"))',
    );
    const events = await view.evaluate('observer.events');
    expect(events.filter(e => e.type === 'session-opened')).toHaveLength(1);
    expect(events.filter(e => e.type === 'push')).toMatchObject([
      { nodeId, pushIndex: 1 },
    ]);
    expect(events.some(e => e.type === 'renewed-proof')).toBe(false);

    // 3 — Disposal must authorize with the proof returned by renewal.
    await view.evaluate('client.session.dispose()');
    await view.evaluate(
      `observer.waitFor(() => observer.events.slice(${events.length}).some(e => e.type === "ticket"))`,
    );
    expect(
      await view.evaluate(
        'observer.events.filter(e => e.type === "push" || e.type === "renewed-proof").map(e => e.type)',
      ),
    ).toEqual(['push', 'renewed-proof']);
  } finally {
    await view.evaluate('observer.close()');
  }
}, 45_000);
