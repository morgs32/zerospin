import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

import { it } from '@effect/vitest';
import { expect, onTestFinished } from 'vitest';

function gameWorkspace() {
  const root = mkdtempSync(join(tmpdir(), 'swift-resources-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const native = join(root, 'packages/native');
  const game = join(root, 'examples/tic-tac-toe');
  const moves = join(root, 'libs/strategy');
  cpSync(join(import.meta.dirname, '../scripts'), join(native, 'scripts'), {
    recursive: true,
  });
  symlinkSync(
    join(import.meta.dirname, '../node_modules'),
    join(native, 'node_modules'),
    'dir',
  );
  mkdirSync(join(game, 'src'), { recursive: true });
  mkdirSync(join(moves, 'code'), { recursive: true });
  writeFileSync(
    join(root, 'pnpm-workspace.yaml'),
    'packages: ["examples/*", "libs/*"]',
  );
  writeFileSync(
    join(game, 'package.json'),
    JSON.stringify({
      name: 'game',
      dependencies: { '@test/moves': 'workspace:*' },
    }),
  );
  writeFileSync(
    join(moves, 'package.json'),
    JSON.stringify({
      name: '@test/moves',
      sideEffects: ['./build/lib/register.js'],
      exports: {
        './*': { browser: './build/lib/*.js', default: './server.js' },
        './unused': { import: './missing.js', source: './code/unused.ts' },
        './blocked': null,
        './#span': null,
      },
      imports: {
        '#span': {
          profile: './profile.js',
          default: './build/lib/disabled.js',
        },
      },
    }),
  );
  writeFileSync(
    join(moves, 'tsconfig.lib.json'),
    JSON.stringify({
      compilerOptions: { rootDir: 'code', outDir: 'build/lib' },
    }),
  );
  writeFileSync(
    join(moves, 'code/opening.ts'),
    "import './register.js'; export { move } from '#span';",
  );
  writeFileSync(
    join(moves, 'code/disabled.ts'),
    "export const move = 'center';",
  );
  writeFileSync(join(moves, 'code/unused.ts'), "throw Error('unused code');");
  writeFileSync(
    join(moves, 'code/register.ts'),
    'globalThis.registered = true;',
  );
  const bundle = join(native, 'dist/tic-tac-toe.js');
  return {
    bundle,
    build(entry: string) {
      writeFileSync(join(game, 'src/nativeGameSession.ts'), entry);
      execFileSync('bun', ['--no-install', 'scripts/build.mjs'], {
        cwd: native,
        stdio: 'pipe',
      });
      return readFileSync(bundle, 'utf8');
    },
  };
}

it('bundles workspace exports and private imports from source, respecting sideEffects', () => {
  const game = gameWorkspace();
  const bundle = game.build(
    "import '@test/moves/unused'; export { move } from '@test/moves/opening';",
  );
  const context = {};
  runInNewContext(bundle, context);
  expect(context).toMatchObject({
    ZerospinApp: { move: 'center' },
    registered: true,
  });
  expect(bundle).not.toContain('unused code');
});

it.each([
  {
    specifier: '@test/moves/#span',
    reason: 'Missing "./#span" specifier in "@test/moves" package',
  },
  {
    specifier: '@test/moves/blocked',
    reason: 'Missing "./blocked" specifier in "@test/moves" package',
  },
  {
    specifier: 'esbuild/lib/main',
    reason: 'Undeclared dependency esbuild',
  },
])('rejects $specifier without emitting a bundle', ({ specifier, reason }) => {
  const game = gameWorkspace();
  expect(() => game.build(`import '${specifier}';`)).toThrow(
    `game imports ${specifier}: ${reason}`,
  );
  expect(existsSync(game.bundle)).toBe(false);
});

it('builds both resources offline and leaves them intact on a stale lock', () => {
  const root = mkdtempSync(join(tmpdir(), 'swift-install-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const checkout = join(import.meta.dirname, '../../..');
  for (const input of [
    'package.json',
    'pnpm-workspace.yaml',
    'pnpm-lock.yaml',
    'patches',
    'packages/native/scripts',
    'packages/native/package.json',
    'examples/tic-tac-toe/package.json',
  ]) {
    cpSync(join(checkout, input), join(root, input), { recursive: true });
  }
  const native = join(root, 'packages/native');
  const game = join(root, 'examples/tic-tac-toe');
  mkdirSync(join(native, 'src'));
  mkdirSync(join(game, 'src'));
  writeFileSync(join(native, 'src/host.js'), "globalThis.host = 'ready';");
  writeFileSync(
    join(game, 'src/nativeGameSession.ts'),
    "export { isEqual } from 'es-toolkit';",
  );
  const build = () =>
    execFileSync(
      'bun',
      ['--no-install', 'packages/native/scripts/buildSwiftResources.mjs'],
      {
        cwd: root,
        stdio: 'pipe',
        env: { ...process.env, pnpm_config_offline: 'true' },
      },
    );
  build();
  const hostPath = join(
    root,
    'packages/swift/Sources/Zerospin/Resources/host.bundle.js',
  );
  const gamePath = join(native, 'dist/tic-tac-toe.js');
  const host = readFileSync(hostPath, 'utf8');
  const bundle = readFileSync(gamePath, 'utf8');
  expect(host).toContain('ready');
  expect(bundle).toContain('ZerospinApp');
  expect(existsSync(join(root, 'node_modules'))).toBe(false);

  writeFileSync(join(native, 'src/host.js'), "globalThis.host = 'changed';");
  function expectRefusal(reason: string) {
    expect(build).toThrow(`tic-tac-toe imports ${reason}`);
    expect(readFileSync(hostPath, 'utf8')).toBe(host);
    expect(readFileSync(gamePath, 'utf8')).toBe(bundle);
  }

  const lockPath = join(root, 'pnpm-lock.yaml');
  const lock = readFileSync(lockPath, 'utf8');
  writeFileSync(lockPath, lock.replaceAll('  es-toolkit@', '  missing@'));
  expectRefusal('es-toolkit: Missing locked package for es-toolkit');

  const entry = join(game, 'src/nativeGameSession.ts');
  writeFileSync(entry, "import '@zerospin/native';");
  writeFileSync(
    lockPath,
    lock.replaceAll('link:../../packages/native', 'link:../../packages/other'),
  );
  expectRefusal(
    '@zerospin/native: Invalid workspace link for @zerospin/native',
  );

  writeFileSync(lockPath, lock);
  writeFileSync(entry, "import 'es-toolkit';");
  writeFileSync(
    join(game, 'package.json'),
    JSON.stringify({
      name: 'tic-tac-toe',
      dependencies: { 'es-toolkit': '0.0.0' },
    }),
  );
  expectRefusal('es-toolkit: No matching frozen resolution for es-toolkit');
}, 60000);
