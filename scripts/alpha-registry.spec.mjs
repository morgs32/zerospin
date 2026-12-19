import { hash } from 'node:crypto';

import { afterEach, expect, it, vi } from 'vitest';

import { waitForTarballs } from './alpha-registry.mjs';

vi.mock('node:timers/promises', () => ({ setTimeout: async () => {} }));

const registry = new URL('https://registry.example/');
const version = '1.0.0-alpha.23';
const packages = ['@zerospin/sdk', '@zerospin/system-worker'].map(name => ({
  name,
  integrity: 'sha512-' + hash('sha512', name, 'base64'),
}));

function serveRegistry(download) {
  vi.stubGlobal('fetch', async url => {
    const path = decodeURIComponent(new URL(url).pathname.slice(1));
    if (path.endsWith('.tgz')) return download(path.slice(0, -4));
    const { integrity } = packages.find(pkg => pkg.name === path);
    const dist = { integrity, tarball: new URL(path + '.tgz', registry) };
    return Response.json({ versions: { [version]: { dist } } });
  });
}

afterEach(() => vi.unstubAllGlobals());

it('waits for a listed tarball to become downloadable without refetching ready packages', async () => {
  const downloads = [];
  serveRegistry(name => {
    const pending =
      name === '@zerospin/system-worker' && !downloads.includes(name);
    downloads.push(name);
    return pending ? new Response(null, { status: 404 }) : new Response(name);
  });

  await waitForTarballs(registry, version, packages);
  expect(downloads.sort()).toEqual([
    '@zerospin/sdk',
    '@zerospin/system-worker',
    '@zerospin/system-worker',
  ]);
});

it('rejects incorrect tarball bytes even when the registry reports the expected integrity', async () => {
  serveRegistry(() => new Response('wrong content'));
  await expect(
    waitForTarballs(registry, version, [packages[0]]),
  ).rejects.toThrow(
    'Downloaded tarball integrity mismatch for @zerospin/sdk@1.0.0-alpha.23',
  );
});

it('names the unavailable package and HTTP status when propagation times out', async () => {
  serveRegistry(() => new Response(null, { status: 503 }));
  await expect(
    waitForTarballs(registry, version, [packages[1]]),
  ).rejects.toThrow(
    /timed out.*@zerospin\/system-worker@1\.0\.0-alpha\.23.*HTTP 503/,
  );
});
