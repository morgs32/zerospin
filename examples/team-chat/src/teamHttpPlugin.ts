import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import type { Plugin } from 'vite';

import { teamHttp } from './teamHttp.server.ts';

export function teamHttpPlugin(): Plugin {
  async function middleware(
    req: IncomingMessage,
    res: ServerResponse,
    next: () => void,
  ) {
    if (
      !req.url?.startsWith('/teams/') &&
      !req.url?.startsWith('/zerospin/actor/')
    ) {
      return next();
    }
    try {
      const origin = 'https://team-chat.zerospin.localhost';
      const chunks: Buffer[] = [];
      let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        if (length > 6 * 1024 * 1024) {
          res.writeHead(413).end();
          return;
        }
        chunks.push(chunk);
      }
      const headers = new Headers();
      for (const name of Object.keys(req.headersDistinct)) {
        for (const item of req.headersDistinct[name] ?? []) {
          headers.append(name, item);
        }
      }
      const request = new Request(new URL(req.url, origin), {
        method: req.method ?? 'GET',
        headers,
        ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
      });
      const response = await teamHttp(
        request,
        process.env.VITE_ZEROSPIN_API_URL ??
          'https://api.team-chat.zerospin.localhost',
        process.env.ZEROSPIN_SECRET_KEY ?? 'sk_dev',
        process.env.VITE_ZEROSPIN_PUBLISHABLE_KEY ?? 'pk_dev',
      );
      response.headers.forEach((value, name) => {
        // Fetch exposes decoded bytes even when the upstream header describes compression.
        if (name !== 'content-encoding' && name !== 'content-length') {
          res.setHeader(name, value);
        }
      });
      res.statusCode = response.status;
      if (response.body) {
        await pipeline(Readable.from(response.body.values()), res);
      } else {
        res.end();
      }
    } catch (error) {
      console.error('Team chat attachment request failed', error);
      if (!res.headersSent) res.writeHead(500, { 'Cache-Control': 'no-store' });
      res.end();
    }
  }
  return {
    name: 'team-chat-http',
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}
