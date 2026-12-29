import { cp, mkdir, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';
import { resolve as resolveExport } from 'resolve.exports';

import { swiftResourceBuilds } from './swiftResourceBuilds.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const { host, game } = swiftResourceBuilds({ root, resolveExport });
if (process.argv.includes('--package')) {
  const swift = resolve(root, 'packages/swift');
  const packagedSwift = resolve(root, 'packages/native/swift');
  await build(host);
  await mkdir(packagedSwift, { recursive: true });
  await cp(
    resolve(swift, 'Package.swift'),
    resolve(packagedSwift, 'Package.swift'),
  );
  await rm(resolve(packagedSwift, 'Sources'), { recursive: true, force: true });
  await cp(resolve(swift, 'Sources'), resolve(packagedSwift, 'Sources'), {
    recursive: true,
  });
} else {
  await build(game);
}
