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
