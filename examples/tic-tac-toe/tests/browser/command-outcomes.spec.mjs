import { expect, test } from 'bun:test';

import { openHostPage, registerConnectedHost } from './connectedHost.mjs';

registerConnectedHost();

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
  test(`${family} keeps a terminal admission refusal readable across reload and blocks further staging`, async () => {
    await using view = await openHostPage();
    await view.evaluate(
      `void(globalThis.url="https://plan283-production-refusal-${crypto.randomUUID()}.invalid")`,
    );
    let original;
    for (const launch of [open, offline]) {
      await view.evaluate(`${launch}.then(client=>{globalThis.client=client})`);
      if (launch === open) {
        expect(
          await view.evaluate(
            `client.stage({session:client.session,...${command}})._tag`,
          ),
        ).toBe('Success');
      }
      if (launch === open) {
        await view.evaluate(`new Promise(resolve => {
          const stop = client.session.store.subscribe(() => {
            if (client.session.store.getState().failure) {
              stop();
              resolve();
            }
          });
          if (client.session.store.getState().failure) {
            stop();
            resolve();
          }
        })`);
      }
      const rows = await view.evaluate(
        'client.session.readSubmissions({limit:2}).then(rows => JSON.parse(JSON.stringify(rows)))',
      );
      expect(rows).toMatchObject([
        {
          id: null,
          sessionIndex: 1,
          pushIndex: 1,
          outcome: {
            phase: 'admission',
            _tag: 'Failure',
            failure: { code: 'command-admission-grant-invalid' },
          },
        },
      ]);
      expect(rows[0].outcome.finalizedAt).toBeUndefined();
      if (original) expect(rows).toEqual(original);
      original = rows;
      expect(
        await view.evaluate(
          `client.stage({session:client.session,...${command}})._tag`,
        ),
      ).toBe('Failure');
      expect(await view.evaluate('client.read().pushIndex')).toBe(1);
      await view.evaluate('client.session.dispose()');
    }
  }, 45000);

  /*
   * 1. Install the refusal on its originating Session.
   * 2. Reopen offline and stage another command on the same producer.
   */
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

    // 1 — Roll back the prediction even though the code also names a Session denial.
    expect(
      await view.evaluate('client.session.store.getState().failure?.code'),
    ).toBe('session-access-revoked');
    expect(await view.evaluate(read)).toEqual(original);
    await view.evaluate('client.session.dispose()');

    // 2 — The next push must follow the refused command at position one.
    const saved = await view.evaluate(
      `${offline}.then(client => {globalThis.client = client; return client.read()})`,
    );
    expect(
      await view.evaluate('client.session.store.getState().failure'),
    ).toBeNull();
    expect(saved).toMatchObject({ nodeId, pushIndex: 1, outcomeIndex: 1 });
    expect(await view.evaluate(read)).toEqual(original);
    await view.evaluate(
      `void client.stage({session:client.session,...${command}})`,
    );
    await view.evaluate('client.waitForRetention(2)');
    expect(await view.evaluate('client.read()')).toMatchObject({
      nodeId,
      pushIndex: 2,
      outcomeIndex: 1,
    });
    expect(await view.evaluate(read)).toEqual(updated);
    await view.evaluate('client.session.dispose()');
  }, 45_000);

  /*
   * 1. Capture the original before the expiry challenge and lost admission reply.
   * 2. Match both submissions and the replay to one installed outcome.
   */
  test(`${family} recovers private resolution after renewal and a lost admission reply`, async () => {
    await using view = await openHostPage();
    await view.evaluate(
      `void (globalThis.url = "https://plan283-production-lost-${crypto.randomUUID()}.invalid", globalThis.account = driver.observeHostRecovery(url))`,
    );
    const { nodeId } = await view.evaluate(
      `${open}.then(client => {globalThis.client = client; return client.read()})`,
    );
    try {
      // 1 — Read the encoded original before yielding to the SharedWorker.
      await view.evaluate(renew);
      const payload = await view.evaluate(`(() => {
        const { session } = client;
        client.stage({ session, ...${command} });
        const { db } = session.store.getState().initialized;
        return db.values("SELECT payload FROM commands WHERE sessionIndex = 1")[0][0];
      })()`);
      await view.evaluate(
        'account.waitFor(() => account.events.some(event => event.type === "replayed-outcome"))',
      );
      await view.evaluate('client.waitForOutcome()');

      // 2 — The retry keeps the original bytes and the replay uses the admitted ID.
      const events = await view.evaluate('account.events');
      const observed = type => events.filter(event => event.type === type);
      const protocol = events.map(event => event.type);
      expect(
        protocol.filter(type =>
          ['session-opened', 'push', 'admitted', 'replayed-outcome'].includes(
            type,
          ),
        ),
      ).toEqual([
        'session-opened',
        'push',
        'push',
        'admitted',
        'replayed-outcome',
      ]);
      const pushes = observed('push');
      const originalPush = {
        type: 'push',
        worker: true,
        payload,
        nodeId,
        pushIndex: 1,
      };
      expect(pushes).toEqual([originalPush, originalPush]);
      expect(JSON.parse(payload)).toMatchObject(author);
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
          ...originalPush,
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
