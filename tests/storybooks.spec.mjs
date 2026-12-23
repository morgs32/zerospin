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

  test.each(interactions.map(story => story.id))(
    '%s',
    async id => {
      await using server = serveStorybook(directory);
      await using view = new Bun.WebView({
        backend: {
          type: 'chrome',
          url: false,
          argv: ['--allow-insecure-localhost'],
        },
      });
      using _deadline = setTimeout(() => view.close(), 45_000);
      const origin = process.env.PORTLESS_URL ?? server.url;
      const url = new URL('/iframe.html', origin);
      url.searchParams.set('id', id);
      url.searchParams.set('viewMode', 'story');
      url.searchParams.set('autoplay', 'true');
      await view.navigate(url.href);

      // Fast plays can finish before navigate returns. Read the channel's retained events.
      while (true) {
        const { result, error } = await view.evaluate(`(() => {
          const last = event => window.__STORYBOOK_ADDONS_CHANNEL__?.last(event)?.[0];
          return {
            result: last('storyFinished'),
            error: last('playFunctionThrewException') ?? last('storyThrewException')
              ?? last('storyErrored') ?? last('unhandledErrorsWhilePlaying')?.[0],
          };
        })()`);
        if (error) throw new Error(error.message ?? JSON.stringify(error));
        if (result) {
          expect(result).toMatchObject({ storyId: id, status: 'success' });
          return;
        }
        await Bun.sleep(100);
      }
    },
    60_000,
  );
}

function serveStorybook(directory) {
  return Bun.serve({
    hostname: '127.0.0.1',
    port: Number(process.env.PORT ?? 0),
    async fetch(request) {
      const file = Bun.file(directory + new URL(request.url).pathname);
      return (await file.exists())
        ? new Response(file)
        : new Response(null, { status: 404 });
    },
  });
}
