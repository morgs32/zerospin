import { readFile } from 'node:fs/promises';

import { onTestFinished, vi } from 'vitest';

export function allowOnlyLocalSqliteWasm() {
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async input => {
      const url = new URL(
        input instanceof Request ? input.url : input.toString(),
      );
      if (
        url.protocol !== 'file:' ||
        !url.pathname.endsWith('/wa-sqlite.wasm')
      ) {
        throw new Error('Unexpected network access while disconnected');
      }
      return new Response(await readFile(url), {
        headers: { 'Content-Type': 'application/wasm' },
      });
    });
  onTestFinished(() => fetch.mockRestore());
}
