import { expect, test } from 'bun:test';

import { openHostPage, registerConnectedHost } from './connectedHost.mjs';

registerConnectedHost();

async function openMatrix(view) {
  await view.evaluate(`(async () => {
    globalThis.url = 'https://plan283-production-matrix-${crypto.randomUUID()}.invalid';
    globalThis.client = await driver.openAggregateMatrix(url);
    await client.stage();
  })()`);
}
async function send(view, step, condition) {
  return view.evaluate(`(async () => {
    client.send(${JSON.stringify(step)});
    return client.readWhen(${condition});
  })()`);
}

test('Aggregate advances empty ranges and repairs overlap without repeating its prediction', async () => {
  await using view = await openHostPage();
  await openMatrix(view);
  try {
    expect(await send(view, 'zero', 's => s.index === 1')).toMatchObject({
      index: 1,
      amount: 1,
    });
    await view.evaluate('client.send("duplicate")');
    await view.evaluate(
      'client.readWhen(s => s.index === 1 && s.amount === 0)',
    );
    expect(
      await view.evaluate('client.session.readSubmissions({limit:2})'),
    ).toMatchObject([{ pushIndex: 1, outcome: { _tag: 'Failure' } }]);
    expect(await send(view, 'middle', 's => s.index === 2')).toMatchObject({
      amount: 7,
    });
    expect(await send(view, 'overlap', 's => s.index === 3')).toMatchObject({
      amount: 0,
    });
    await view.evaluate(
      'client.observed.waitFor(() => client.events.filter(event => event.type === "resource-page").length === 1)',
    );
    const retained = await view.evaluate(
      'client.session.readSubmissions({limit:2})',
    );
    expect(retained).toHaveLength(1);
    expect(retained[0]).toMatchObject({
      pushIndex: 1,
      outcome: { _tag: 'Failure' },
    });

    // Keep the fixture Worker alive through the replacement and deliver to the retired socket.
    await view.evaluate(`(async () => {
      globalThis.successor = await driver.openAggregateCounter(url, 'matrix', false);
      await client.detach();
      client.send('stale');
      await client.observed.waitFor(() => client.events.some(event => event.type === 'matrix-stale-dispatched'));
    })()`);
    expect(
      await view.evaluate(`successor.session.store.getState().aggregateIndex`),
    ).toBe(3);
    expect(
      await view.evaluate(`successor.session.readSubmissions({limit:2})`),
    ).toEqual(retained);
    await view.evaluate('successor.session.dispose()');
  } finally {
    await view.evaluate('client.close()');
  }
}, 45_000);

for (const step of ['bad-base', 'bad-end', 'wrong-node', 'wrong-view']) {
  test(`Aggregate withholds conflicting ${step} evidence from the attached Session`, async () => {
    await using view = await openHostPage();
    await openMatrix(view);
    try {
      await send(view, 'zero', 's => s.index === 1');
      await view.evaluate(`client.send(${JSON.stringify(step)})`);
      const detached = step === 'wrong-node' || step === 'wrong-view';
      if (detached) {
        await view.evaluate(
          'client.observed.waitFor(() => client.events.some(event => event.type === "matrix-socket-closed"))',
        );
      } else {
        await view.evaluate(
          'client.observed.waitFor(() => client.events.some(event => event.type === "follow"))',
        );
        await view.evaluate(
          'client.readWhen(s => s.status === "online" && s.amount === 1)',
        );
      }
      expect(
        await view.evaluate(
          'client.seen.some(s => s.amount === 999 || s.index > 1)',
        ),
      ).toBe(false);
      if (detached) {
        expect(
          await view.evaluate(`(async () => {
          await client.detach();
          const {session} = await driver.openAggregateCounter(url, "matrix", false);
          try {
            return { index: session.store.getState().aggregateIndex, rows: await session.readSubmissions({ limit: 2 }) };
          } finally {
            await session.dispose();
          }
        })()`),
        ).toMatchObject({ index: 1, rows: [{ pushIndex: 1, outcome: null }] });
      } else {
        expect(await view.evaluate('client.read()')).toMatchObject({
          index: 1,
          amount: 1,
        });
        expect(
          await view.evaluate('client.session.readSubmissions({limit:2})'),
        ).toMatchObject([{ pushIndex: 1, outcome: null }]);
      }
    } finally {
      await view.evaluate('client.close()');
    }
  }, 45_000);
}

test('Aggregate retries an interrupted live recovery from the installed checkpoint', async () => {
  await using view = await openHostPage();
  await openMatrix(view);
  try {
    await send(view, 'zero', 's => s.index === 1');
    await view.evaluate('client.send("interrupt-gap")');
    await view.evaluate(
      'client.observed.waitFor(() => client.events.some(event => event.type === "recovery-page-interrupted"))',
    );
    expect(
      await view.evaluate('client.readWhen(s => s.status === "offline")'),
    ).toMatchObject({ index: 1, amount: 1 });
    expect(
      await view.evaluate(
        'client.readWhen(s => s.index === 3 && s.status === "online")',
      ),
    ).toMatchObject({ amount: 8 });
    expect(
      await view.evaluate('client.session.readSubmissions({limit:2})'),
    ).toMatchObject([{ pushIndex: 1, outcome: null }]);
  } finally {
    await view.evaluate('client.close()');
  }
}, 45_000);

test('Aggregate follows H+1 committed after final resource capture without another write', async () => {
  await using view = await openHostPage();
  await openMatrix(view);
  try {
    await send(view, 'zero', 's => s.index === 1');
    expect(
      await send(
        view,
        'capture-tail',
        's => s.index === 2 && s.status === "online"',
      ),
    ).toMatchObject({ amount: 8 });
    expect(
      await view.evaluate('client.session.readSubmissions({limit:2})'),
    ).toMatchObject([{ pushIndex: 1, outcome: null }]);
  } finally {
    await view.evaluate('client.close()');
  }
}, 45_000);
