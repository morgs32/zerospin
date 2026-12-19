import { expect, test } from 'bun:test';

import * as Bun from 'bun';

for (const directory of [
  'packages/devtools-storybook/dist/storybook',
  'packages/studio/storybook-static',
]) {
  const { entries } = await Bun.file(`${directory}/index.json`).json();
  const interactions = Object.values(entries).filter(
    entry => entry.type === 'story' && entry.tags.includes('play-fn'),
  );
  if (!interactions.length) throw new Error(`No interactions in ${directory}`);

  for (const { id } of interactions) {
    test(id, () => runInteraction(directory, id), 60_000);
  }
}

async function runInteraction(directory, id) {
  await using server = Bun.serve({
    hostname: '127.0.0.1',
    port: Number(process.env.PORT ?? 0),
    async fetch(request) {
      const file = Bun.file(directory + new URL(request.url).pathname);
      return (await file.exists())
        ? new Response(file)
        : new Response(null, { status: 404 });
    },
  });
  await using view = new Bun.WebView({
    backend: {
      type: 'chrome',
      url: false,
      argv: ['--allow-insecure-localhost'],
    },
  });
  using deadline = setTimeout(() => view.close(), 45_000);
  const url = new URL('/iframe.html', process.env.PORTLESS_URL ?? server.url);
  url.searchParams.set('id', id);
  url.searchParams.set('viewMode', 'story');
  url.searchParams.set('autoplay', 'true');
  await view.navigate(url.href);

  // The preview may finish before navigation returns. Read its last event
  // so both synchronous assertions and asynchronous interactions count.
  while (true) {
    const { result, error } = await view.evaluate(`(() => {
      const channel = window.__STORYBOOK_ADDONS_CHANNEL__;
      return {
        result: channel?.last('storyFinished')?.[0],
        error: channel?.last('playFunctionThrewException')?.[0]
          ?? channel?.last('storyThrewException')?.[0]
          ?? channel?.last('storyErrored')?.[0]
          ?? channel?.last('unhandledErrorsWhilePlaying')?.[0]?.[0],
      };
    })()`);
    if (error) throw new Error(error.message ?? JSON.stringify(error));
    if (result) {
      expect(result).toMatchObject({ storyId: id, status: 'success' });
      break;
    }
    await Bun.sleep(100);
  }
}
