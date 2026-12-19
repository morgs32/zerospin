import { expect, test } from 'bun:test';

import * as Bun from 'bun';

import {
  serveBrowserFixture,
  ticTacToeOrigin,
} from './serveBrowserFixture.mjs';

test('retains a staged increment while the authoritative counter stays at zero', async () => {
  const html = new URL('./dist/index.html', import.meta.url);
  const url = new URL(`/@fs${html.pathname}`, ticTacToeOrigin);
  await using _server = await serveBrowserFixture(
    url,
    'Aggregate host fixture',
  );
  await using view = new Bun.WebView({
    backend: {
      type: 'chrome',
      url: false,
      argv: ['--allow-insecure-localhost'],
    },
    console,
  });
  using _deadline = setTimeout(() => view.close(), 25_000);
  await view.navigate(url.href);
  const { commands, resources } = await view.evaluate(
    'import("./aggregate-host.driver.js").then(driver => driver.retainIncrement())',
  );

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
}, 90_000);

test('fresh Actor access clears only the interrupted grant from the browser', async () => {
  const html = new URL('./dist/index.html', import.meta.url);
  const url = new URL(`/@fs${html.pathname}`, ticTacToeOrigin);
  await using _server = await serveBrowserFixture(
    url,
    'Aggregate host fixture',
  );
  await using view = new Bun.WebView({
    backend: {
      type: 'chrome',
      url: false,
      argv: ['--allow-insecure-localhost'],
    },
    console,
  });
  using _deadline = setTimeout(() => view.close(), 25_000);
  await view.navigate(url.href);
  for (const development of [false, true]) {
    expect(
      await view.evaluate(
        `import("./aggregate-host.driver.js").then(driver => driver.replaceGrant(${development}))`,
      ),
    ).toEqual({
      continued: true,
      interrupted: false,
      otherMailbox: true,
      resumed: 'thursday',
      freshSnapshot: true,
      freshNode: true,
      oldPush: false,
      oldJournal: null,
      otherJournal: 'pending',
      staleAccess: 'session-access-revoked',
    });
  }
  for (const phase of [
    'credentials',
    'socket',
    'replay',
    'interrupted',
    'recovery',
  ]) {
    expect(
      await view.evaluate(
        `import("./aggregate-host.driver.js").then(driver => driver.deniedAccess("${phase}"))`,
      ),
    ).toEqual({
      failure: 'session-access-revoked',
      offline: 'node-offline-identity-missing',
      retained: false,
    });
  }
  expect(
    await view.evaluate(
      'import("./aggregate-host.driver.js").then(driver => driver.lateGrantResponses())',
    ),
  ).toEqual({
    stale: 'session-grant-changed',
    retained: 'thursday',
    interrupted: true,
    retainedOldStorage: false,
  });
}, 90_000);
