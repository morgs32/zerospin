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

const [sdk, worker] = packages;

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
    const pending = name === worker.name && !downloads.includes(name);
    downloads.push(name);
    return pending ? new Response(null, { status: 404 }) : new Response(name);
  });

  await waitForTarballs(registry, version, packages);
  expect(downloads.sort()).toEqual([sdk.name, worker.name, worker.name]);
});

const label = sdk.name + '@' + version;
const swapped = { ...sdk, integrity: worker.integrity };
const metadataMismatch = `Registry integrity mismatch for ${label}. Prepare a fresh group version.`;
const bytesMismatch = `Downloaded tarball integrity mismatch for ${label}.`;
const timeout = `Registry readback timed out: ${label} tarball returned HTTP 503`;
it.each([
  ['wrong registry digest', swapped, 200, 0, metadataMismatch],
  ['incorrect bytes', sdk, 200, 1, bytesMismatch],
  ['forbidden', sdk, 403, 1, `Cannot download ${label}: HTTP 403.`],
  ['timeout', sdk, 503, 31, timeout],
])('bounds downloads on %s', async (_, pkg, status, attempts, message) => {
  const download = vi.fn(() => new Response('wrong content', { status }));
  serveRegistry(download);
  await expect(waitForTarballs(registry, version, [pkg])).rejects.toThrow(
    new Error(message),
  );
  expect(download).toHaveBeenCalledTimes(attempts);
});
