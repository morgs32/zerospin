import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

import type { IAvatarEnvironment } from '#avatar-api';
import type { Plugin } from 'vite';
import { getPlatformProxy } from 'wrangler';

export function avatarApiPlugin(): Plugin {
  return {
    name: 'username-avatar-api',
    configureServer(server) {
      const openBindings = () =>
        getPlatformProxy<IAvatarEnvironment>({
          configPath: fileURLToPath(
            new URL('../wrangler.jsonc', import.meta.url),
          ),
        });
      let bindings: ReturnType<typeof openBindings> | undefined;
      server.httpServer?.once('close', () => {
        void bindings?.then(proxy => proxy.dispose());
      });
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith('/avatar/')) return next();
        try {
          bindings ??= openBindings().catch(error => {
            bindings = undefined;
            throw error;
          });
          const { env } = await bindings;
          const { default: api } =
            await server.ssrLoadModule('/src/avatarApi.ts');
          const headers = new Headers();
          for (let i = 0; i < req.rawHeaders.length; i += 2) {
            headers.append(req.rawHeaders[i], req.rawHeaders[i + 1]);
          }
          const body = req.method === 'PUT' ? Readable.toWeb(req) : undefined;
          if (body && !(body instanceof ReadableStream)) {
            throw new TypeError('Expected a Web stream for the avatar upload.');
          }
          const init = {
            method: req.method,
            headers,
            body,
            duplex: 'half',
          } as const;
          const request = new Request(
            new URL(req.url, 'https://username.zerospin.localhost'),
            init,
          );
          const response: Response = await api.fetch(
            request,
            req.url === '/avatar/session'
              ? {
                  ...env,
                  AVATAR_SIGNING_KEY: await readFile(
                    new URL('../.example-signing.local.pem', import.meta.url),
                    'utf8',
                  ),
                }
              : env,
          );
          res.writeHead(response.status, Object.fromEntries(response.headers));
          if (response.body) {
            for await (const chunk of response.body) res.write(chunk);
          }
          res.end();
        } catch (error) {
          next(error);
        }
      });
    },
  };
}
