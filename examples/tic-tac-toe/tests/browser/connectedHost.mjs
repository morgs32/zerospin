import { afterAll, beforeAll } from 'bun:test';

import * as Bun from 'bun';

import { logFlag } from '../../../../tests/support/diagnoseRequest.mjs';
import {
  serveBrowserFixture,
  ticTacToeOrigin,
} from '../../../../tests/support/serveBrowserFixture.mjs';

const html = new URL(
  '../../../../packages/browser/tests/browser/dist/index.html',
  import.meta.url,
);
export const hostUrl = new URL(`/@fs${html.pathname}`, ticTacToeOrigin);

export function registerConnectedHost() {
  let server;
  beforeAll(async () => {
    server = await serveBrowserFixture(hostUrl, 'Aggregate host fixture');
  }, 65_000);
  afterAll(async () => server?.[Symbol.asyncDispose]());
}

export async function openHostPage() {
  const view = new Bun.WebView({
    backend: {
      type: 'chrome',
      url: false,
      argv: ['--allow-insecure-localhost', logFlag],
    },
    console,
  });
  try {
    await view.navigate(hostUrl.href);
    await view.evaluate(
      'import("./aggregate-host.driver.js").then(driver=>{globalThis.driver=driver})',
    );
    return view;
  } catch (error) {
    // The caller's await using only takes ownership after setup succeeds.
    await view.close();
    throw error;
  }
}
