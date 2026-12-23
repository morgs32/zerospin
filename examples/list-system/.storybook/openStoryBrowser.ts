import { fork, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { on, once } from 'node:events';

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
      const replies = on(child, 'message', { close: ['exit'] });
      child.send({ id, ...size });
      for await (const [reply] of replies) {
        if (reply.id !== id) continue;
        if (reply.error) throw new Error(reply.error);
        return;
      }
      throw new Error('The Storybook browser closed during resize.');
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
      if (child.pid !== undefined) children.set(sessionId, child);
      child.once('exit', () => {
        if (children.get(sessionId) === child) children.delete(sessionId);
      });
      for await (const [message] of on(child, 'message', { close: ['exit'] })) {
        if (message === 'ready') return;
      }
      throw new Error(
        `Bun.WebView exited before navigation (${child.signalCode ?? child.exitCode}).`,
      );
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
