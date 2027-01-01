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

function readSubmissions(view, limit, beforePushIndex) {
  return view.evaluate(
    `client.session.readSubmissions(${JSON.stringify({ limit, beforePushIndex })}).then(rows => JSON.parse(JSON.stringify(rows)))`,
  );
}

test('Aggregate pages past 100 submissions and retains its exact outcomes and offline pending edit', async () => {
  await using first = await openHostPage();
  await using second = await openHostPage();
  const url =
    'https://plan283-production-counter-submissions-' +
    crypto.randomUUID() +
    '.invalid';
  const open = (view, offline) =>
    view.evaluate(
      `driver.openAggregateCounter(${JSON.stringify(url)}, "alice", ${offline}, {submissions: true}).then(client => {globalThis.client = client; return client.session.store.getState().nodeState.nodeId})`,
    );
  try {
    const nodeId = await open(first, false);
    await first.evaluate(`(async () => {
      for (let index = 1; index <= 102; index++) {
        const staged = client.stage({session: client.session, contractName: "increment", payload: {}});
        if (staged._tag !== "Success") throw new Error(staged.failure.message);
        await client.waitForOutcome(index);
      }
    })()`);
    const recent = await readSubmissions(first, 100);
    expect(recent.map(row => row.pushIndex)).toEqual(
      Array.from({ length: 100 }, (_, index) => 102 - index),
    );
    const oldest = await readSubmissions(first, 100, recent.at(-1).pushIndex);
    const finalizedAt = '2026-10-27T01:00:00.000Z';
    expect(oldest).toMatchObject([
      {
        pushIndex: 2,
        payload: {},
        outcome: {
          _tag: 'Failure',
          failure: {
            code: 'operation-unique-conflict',
            message: 'The counter already exists.',
          },
          finalizedAt,
        },
      },
      {
        pushIndex: 1,
        payload: {},
        outcome: { _tag: 'Success', success: 1, finalizedAt },
      },
    ]);
    expect(recent[0]).toMatchObject({
      outcome: { _tag: 'Success', success: 101, finalizedAt },
    });

    expect(await open(second, false)).toBe(nodeId);
    expect(await readSubmissions(second, 100)).toEqual(recent);
    expect(await readSubmissions(second, 2, 3)).toEqual(oldest);
    await second.evaluate('client.session.dispose()');
    await first.evaluate('client.session.dispose()');

    expect(await open(first, true)).toBe(nodeId);
    await first.evaluate(`(async () => {
      const staged = client.stage({session: client.session, contractName: "increment", payload: {}});
      if (staged._tag !== "Success") throw new Error(staged.failure.message);
      await client.waitForRetention(103);
    })()`);
    const pending = await readSubmissions(first, 1);
    expect(pending).toMatchObject([
      { pushIndex: 103, payload: {}, outcome: null },
    ]);
    await first.evaluate('client.session.dispose()');

    expect(await open(first, true)).toBe(nodeId);
    expect(await readSubmissions(first, 1)).toEqual(pending);
    expect(await readSubmissions(first, 100, 103)).toEqual(recent);
    expect(await readSubmissions(first, 2, 3)).toEqual(oldest);
    expect(await readSubmissions(first, 1, 1)).toEqual([]);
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

test('Standalone pages past 100 submissions and keeps exact outcomes across tabs and reopen', async () => {
  await using first = await openHostPage();
  await using second = await openHostPage();
  const key = 'standalone-submissions-' + crypto.randomUUID();
  const open = view =>
    view.evaluate(
      `driver.openStandaloneSubmissions(${JSON.stringify(key)}).then(client => {globalThis.client = client; return client.session.store.getState().nodeState.nodeId})`,
    );
  try {
    const nodeId = await open(first);
    await first.evaluate(`(async () => {
      for (let index = 1; index <= 102; index++) {
        const result = client.stage({session: client.session, contractName: "increment", payload: {}});
        if (result._tag !== "Success") throw new Error(result.failure.message);
        await client.waitForOutcome(index);
      }
    })()`);
    const recent = await readSubmissions(first, 100);
    const oldest = await readSubmissions(first, 100, recent.at(-1).pushIndex);
    expect(recent.map(row => row.pushIndex)).toEqual(
      Array.from({ length: 100 }, (_, index) => 102 - index),
    );
    expect(oldest.map(row => row.pushIndex)).toEqual([2, 1]);
    for (const row of [...recent, ...oldest]) {
      expect(row).toMatchObject({
        commandName: 'increment',
        payload: {},
        outcome: { _tag: 'Success', success: 7 + row.pushIndex },
      });
      expect(new Date(row.outcome.finalizedAt).toISOString()).toBe(
        row.outcome.finalizedAt,
      );
    }

    expect(await open(second)).toBe(nodeId);
    expect(await readSubmissions(second, 100)).toEqual(recent);
    expect(await readSubmissions(second, 2, 3)).toEqual(oldest);
    await second.evaluate('client.session.dispose()');
    await first.evaluate('client.session.dispose()');

    expect(await open(first)).toBe(nodeId);
    expect(await readSubmissions(first, 100)).toEqual(recent);
    expect(await readSubmissions(first, 2, 3)).toEqual(oldest);
    expect(await readSubmissions(first, 1, 1)).toEqual([]);
  } finally {
    await Promise.all([
      first.evaluate('globalThis.client?.session.dispose()'),
      second.evaluate('globalThis.client?.session.dispose()'),
    ]);
  }
}, 120_000);
