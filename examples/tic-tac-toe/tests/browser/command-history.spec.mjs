import { expect, test } from 'bun:test';

import { openHostPage, registerConnectedHost } from './connectedHost.mjs';

registerConnectedHost();

test('a private page reopens offline and is retired when a live history read loses access', async () => {
  await using view = await openHostPage();
  await view.evaluate(
    'void(globalThis.url = "https://plan283-production-access-history-"+crypto.randomUUID()+".invalid")',
  );
  for (const step of ['online', 'offline', 'reconnect']) {
    const ids = await view.evaluate(`
      driver.openAggregateCounter(url,"alice",${step === 'offline'}).then(({session}) => {
        globalThis.session = session;
        globalThis.reader = session.commandHistory.open({limit: 2});
        return new Promise((resolve,reject) => {
          globalThis.stop = reader.subscribe(() => {
            const {data, error, loading} = reader.getSnapshot();
            if (error) reject(error);
            if (!loading && data.length) resolve(data.map(row => row.id));
          });
        });
      })
    `);
    expect(ids).toEqual(['cmd_cached']);
    if (step === 'offline') {
      expect(await view.evaluate('reader.getSnapshot().hasOlder')).toBe(false);
    }
    if (step !== 'reconnect') {
      await view.evaluate('stop()');
      await view.evaluate('session.dispose()');
    }
  }

  await view.evaluate(
    'driver.setAccess({request:{apiUrl:url}},"session-access-revoked")',
  );
  await view.evaluate(`new Promise(resolve => {
    session.store.subscribe(() => {
      if (session.store.getState().status === 'failed') resolve();
    });
    window.dispatchEvent(new Event('online'));
  })`);
  expect(await view.evaluate('reader.getSnapshot().data')).toEqual([]);
  await view.evaluate('(stop(),session.dispose())');
  expect(
    await view.evaluate(
      'driver.openAggregateCounter(url,"alice",true).then(()=>null,error=>error.code)',
    ),
  ).toBe('node-offline-identity-missing');
}, 45_000);
