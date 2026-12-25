import { fileURLToPath } from 'node:url';

import * as Bun from 'bun';

export const ticTacToeOrigin = 'https://tic-tac-toe.zerospin.localhost';

// Reuse the configured Vite server only when it can serve this fixture.
export function serveBrowserFixture(url, title) {
  return servePortlessFixture({
    url,
    title,
    route: 'tic-tac-toe.zerospin',
    cwd: fileURLToPath(
      new URL('../../../../examples/tic-tac-toe/', import.meta.url),
    ),
    command: ['pnpm', 'run', 'dev:app'],
    reuse: true,
  });
}

export async function servePortlessFixture(props) {
  const { url, title, route, cwd, command, reuse = false } = props;
  async function ready() {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(2_000),
        tls: { rejectUnauthorized: false },
      });
      return (
        response.ok &&
        (await response.text()).includes(`<title>${title}</title>`)
      );
    } catch {
      return false;
    }
  }
  if (await ready()) {
    if (reuse) return null;
    throw new Error('An isolated fixture is already using ' + url);
  }

  // Let Portless forward shutdown to the fixture and refuse to replace a live route.
  const cli = fileURLToPath(
    new URL('./cli.js', import.meta.resolve('portless')),
  );
  const server = Bun.spawn(['node', cli, route, ...command], {
    cwd,
    env: {
      ...process.env,
      PORTLESS_PORT: '443',
      PORTLESS_HTTPS: '1',
      PORTLESS_WILDCARD: '1',
    },
    stdout: 'inherit',
    stderr: 'inherit',
  });
  // Cancellation can arrive during startup, before the caller owns the disposer.
  const signals = ['SIGINT', 'SIGTERM'];
  function cancel(signal) {
    void stop().then(() => process.exit(signal === 'SIGINT' ? 130 : 143));
  }
  for (const signal of signals) process.on(signal, cancel);
  async function stop() {
    server.kill('SIGTERM');
    await server.exited;
    for (const signal of signals) process.off(signal, cancel);
  }
  try {
    const deadline = performance.now() + 60_000;
    while (performance.now() < deadline) {
      if (server.exitCode !== null || server.signalCode !== null) {
        throw new Error(`Portless exited before serving ${url}`);
      }
      if (await ready()) return { [Symbol.asyncDispose]: stop };
      await Bun.sleep(200);
    }
    throw new Error(`Timed out waiting for ${url}`);
  } catch (error) {
    await stop();
    throw error;
  }
}
