import { createProxyMiddleware } from 'http-proxy-middleware';

import {
  cliVitestPort,
  storybookVitestPort,
  storyTestCookie,
  storyTestProxyPath,
} from './storyTestOrigin.ts';

// oxlint-disable-next-line import/no-default-export -- Storybook loads the default middleware export.
export default function configureStoryTestProxy(app) {
  app.get(storyTestProxyPath, (_request, response) =>
    response.writeHead(204).end(),
  );
  // The test panel and CLI each own a Vitest session. Ordinary Storybook tabs have no cookie.
  for (const port of [cliVitestPort, storybookVitestPort]) {
    app.use(
      createProxyMiddleware({
        target: `http://127.0.0.1:${port}`,
        ws: true,
        pathFilter: (_path, request) =>
          request.headers.cookie
            ?.split('; ')
            .includes(`${storyTestCookie.name}=${port}`) ?? false,
      }),
    );
  }
}
