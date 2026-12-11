import { fork, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';

import type { BrowserProvider, TestProject } from 'vitest/node';

import type { storyTestCookie } from './storyTestOrigin';

declare module 'vitest/browser' {
  interface BrowserCommands {
    __vitest_viewport: (size: {
      width: number;
      height: number;
    }) => Promise<void>;
  }
}

// Vitest and the Storybook test panel run in Node. Each Bun child owns a fresh
// Chromium session and exits when Vitest closes its IPC channel.
export function openStoryBrowser(
  project: TestProject,
  origin: URL,
  cookie: typeof storyTestCookie & { value: string },
): BrowserProvider {
  const children = new Map<string, ChildProcess>();
  project.browser?.registerCommand(
    '__vitest_viewport',
    async ({ sessionId }, size) => {
      const child = children.get(sessionId);
      if (!child) throw new Error('The Storybook browser session has closed.');
      const id = randomUUID();
      await new Promise<void>((resolve, reject) => {
        const onMessage = (reply: { id: string; error?: string }) => {
          if (reply.id !== id) return;
          cleanup();
          if (reply.error) reject(new Error(reply.error));
          else resolve();
        };
        const onExit = () => {
          cleanup();
          reject(new Error('The Storybook browser closed during resize.'));
        };
        const cleanup = () => {
          child.off('message', onMessage);
          child.off('exit', onExit);
        };
        child.on('message', onMessage);
        child.once('exit', onExit);
        child.send({ id, ...size }, error => {
          if (error) {
            cleanup();
            reject(error);
          }
        });
      });
    },
  );
  return {
    name: 'bun-webview',
    supportsParallelism: false,
    getCommandsContext: () => ({}),
    async openPage(sessionId, localUrl) {
      const { pathname, search } = new URL(localUrl);
      const child = fork(
        new URL('./storyWebView.mjs', import.meta.url),
        [new URL(pathname + search, origin).href, JSON.stringify(cookie)],
        { execPath: 'bun', execArgv: [], serialization: 'json' },
      );
      children.set(sessionId, child);
      await new Promise<void>((resolve, reject) => {
        child.once('error', error => {
          if (child.pid === undefined) children.delete(sessionId);
          reject(error);
        });
        child.once('exit', (code, signal) => {
          if (children.get(sessionId) === child) children.delete(sessionId);
          reject(
            new Error(
              `Bun.WebView exited before navigation (${signal ?? code}).`,
            ),
          );
        });
        const onReady = (message: unknown) => {
          if (message === 'ready') {
            child.off('message', onReady);
            resolve();
          }
        };
        child.on('message', onReady);
      });
    },
    async close() {
      await Promise.all(
        [...children.values()].map(async child => {
          const exited = once(child, 'exit');
          if (child.connected) child.disconnect();
          await exited;
        }),
      );
    },
  };
}
