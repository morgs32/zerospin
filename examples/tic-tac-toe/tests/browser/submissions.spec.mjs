import { expect, test } from 'bun:test';

import { openHostPage, registerConnectedHost } from './connectedHost.mjs';

registerConnectedHost();

test('Service submissions page past 100 results and survive offline reopen', async () => {
  await using first = await openHostPage();
  await using second = await openHostPage();
  const url =
    'https://plan283-production-submissions-' +
    crypto.randomUUID() +
    '.invalid';
  const open = (view, account, offline) =>
    view.evaluate(
      `driver.openServiceCounter(${JSON.stringify(url)}, "${account}", "red", ${offline}).then(client => {globalThis.client = client})`,
    );
  try {
    await open(first, 'alice', false);
    await first.evaluate(`(async () => {
      for (let index = 1; index <= 102; index++) {
        const staged = client.stage({session: client.session, contractName: "increment", payload: {}});
        if (staged._tag !== "Success") throw new Error(staged.failure.message);
        await client.waitForOutcome(index).catch(error => {
          throw new Error("Service push " + index + " did not resolve: " + error.message);
        });
      }
    })()`);
    await open(second, 'alice', false);
    expect(
      await second.evaluate(
        'client.session.readSubmissions({limit: 1}).then(rows => rows.map(row => row.pushIndex))',
      ),
    ).toEqual([102]);
    await second.evaluate('client.session.dispose()');
    await first.evaluate('client.session.dispose()');
    await open(first, 'alice', true);
    const page = await first.evaluate(
      'client.session.readSubmissions({limit: 100})',
    );
    expect(page.map(row => row.pushIndex)).toEqual(
      Array.from({ length: 100 }, (_, i) => 102 - i),
    );
    const oldest = await first.evaluate(
      'client.session.readSubmissions({limit: 100, beforePushIndex: 3}).then(rows => JSON.parse(JSON.stringify(rows)))',
    );
    expect(oldest).toMatchObject([
      {
        pushIndex: 2,
        payload: { authorId: 'alice' },
        outcome: {
          _tag: 'Failure',
          failure: { code: 'operation-unique-conflict' },
          finalizedAt: '2026-10-27T01:00:00.000Z',
        },
      },
      {
        pushIndex: 1,
        payload: { authorId: 'alice' },
        outcome: {
          _tag: 'Success',
          success: 1,
          finalizedAt: '2026-10-27T01:00:00.000Z',
        },
      },
    ]);
    expect(
      await first.evaluate(
        'client.session.readSubmissions({limit: 1, beforePushIndex: 1})',
      ),
    ).toEqual([]);
    await first.evaluate(`(async () => {
      const staged = client.stage({session: client.session, contractName: "increment", payload: {}});
      if (staged._tag !== "Success") throw new Error(staged.failure.message);
      await client.waitForRetention(103);
    })()`);
    expect(
      await first.evaluate('client.session.readSubmissions({limit: 1})'),
    ).toMatchObject([{ pushIndex: 103, outcome: null }]);
    await first.evaluate('client.session.dispose()');
    await open(first, 'alice', false);
    await first.evaluate('client.waitForOutcome(103)');
    expect(
      await first.evaluate('client.session.readSubmissions({limit: 1})'),
    ).toMatchObject([
      { pushIndex: 103, outcome: { _tag: 'Success', success: 103 } },
    ]);
    await open(second, 'alice-other-device', false);
    expect(
      await second.evaluate('client.session.readSubmissions({limit: 100})'),
    ).toEqual([]);
  } finally {
    await Promise.all([
      first.evaluate('globalThis.client?.session.dispose()'),
      second.evaluate('globalThis.client?.session.dispose()'),
    ]);
  }
}, 120_000);

test('Aggregate submissions become unavailable after access revocation', async () => {
  await using view = await openHostPage();
  const url =
    'https://plan283-production-access-history-' +
    crypto.randomUUID() +
    '.invalid';
  await view.evaluate(`(async () => {
    globalThis.url = ${JSON.stringify(url)};
    const opened = await driver.openAggregateCounter(url, "alice", false);
    globalThis.session = opened.session;
  })()`);
  expect(await view.evaluate('session.readSubmissions({limit: 50})')).toEqual(
    [],
  );
  await view.evaluate(
    'driver.setAccess({request:{apiUrl:url}},"session-access-revoked")',
  );
  await view.evaluate('driver.revokeHostSocket(url)');
  await view.evaluate(`new Promise(resolve => {
    if (session.store.getState().status === 'failed') return resolve();
    const stop = session.store.subscribe(() => {
      if (session.store.getState().status === 'failed') {
        stop();
        resolve();
      }
    });
  })`);
  expect(await view.evaluate('session.store.getState().failure.code')).toBe(
    'session-access-revoked',
  );
  expect(
    await view.evaluate(
      'Promise.resolve().then(() => session.readSubmissions({limit: 50})).then(() => null, error => error.code)',
    ),
  ).toBe('node-connection-unavailable');
  await view.evaluate('session.dispose()');
}, 45_000);

test('Standalone retains its completed submissions on reopen', async () => {
  await using view = await openHostPage();
  const key = 'standalone-submissions-' + crypto.randomUUID();
  try {
    const completed = await view.evaluate(`(async () => {
      globalThis.client = await driver.openStandaloneSubmissions("${key}");
      for (let index = 1; index <= 2; index++) {
        const result = client.stage({session: client.session, contractName: "increment", payload: {}});
        if (result._tag !== "Success") throw new Error(result.failure.message);
        await client.waitForOutcome(index);
      }
      return JSON.parse(JSON.stringify(await client.session.readSubmissions({limit: 2})));
    })()`);
    expect(completed).toMatchObject([
      { pushIndex: 2, outcome: { _tag: 'Success' } },
      { pushIndex: 1, outcome: { _tag: 'Success' } },
    ]);
    expect(Number.isFinite(Date.parse(completed[1].outcome.finalizedAt))).toBe(
      true,
    );
    await view.evaluate('client.session.dispose()');
    expect(
      await view.evaluate(`(async () => {
      globalThis.client = await driver.openStandaloneSubmissions("${key}");
      return JSON.parse(JSON.stringify(await client.session.readSubmissions({limit: 2})));
    })()`),
    ).toEqual(completed);
  } finally {
    await view.evaluate('globalThis.client?.session.dispose()');
  }
}, 45_000);
