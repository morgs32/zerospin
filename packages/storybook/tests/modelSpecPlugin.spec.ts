import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type * as StorybookPreset from '@zerospin/storybook/preset';
import { createServer } from 'vite';
import { expect, it, vi } from 'vitest';

// Storybook loads presets in Node. Share the same release constructors as the authored config.
const { viteFinal }: typeof StorybookPreset = createRequire(import.meta.url)(
  '@zerospin/storybook/preset',
);

it('refreshes the virtual model data after aliased config dependencies break and recover', async () => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'zerospin-storybook-')),
  );
  const configFile = join(root, 'custom-system.ts');
  const declaration = join(root, 'model.ts');
  const broken = 'throw new Error("Repair the declaration")';
  const linked = join(root, 'shared-models');
  const linkedEntry = join(linked, 'model.js');
  await mkdir(linked);
  await mkdir(join(root, 'node_modules'));
  await symlink(linked, join(root, 'node_modules', 'shared-models'), 'dir');
  await writeFile(
    join(linked, 'package.json'),
    JSON.stringify({
      name: 'shared-models',
      type: 'module',
      exports: './model.js',
    }),
  );
  await writeFile(linkedEntry, 'export const fieldName = "archived"');
  await symlink(
    fileURLToPath(new URL('../node_modules/@zerospin', import.meta.url)),
    join(root, 'node_modules', '@zerospin'),
    'dir',
  );
  await writeFile(
    join(root, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: { paths: { '@authored/*': ['./*'] } },
    }),
  );
  await writeFile(
    configFile,
    [
      "import * as sdk from '@zerospin/sdk';",
      "import { model } from '@authored/model';",
      "const release = sdk.makeAggregateRelease(sdk.defineAggregate({ name: 'list' }), { version: 1, models: { item: model }, system: {}, actors: {} });",
      "export default sdk.makeConfig({ system: sdk.makeSystem({ name: 'demo', aggregates: { list: { releases: { 1: release } } } }) });",
    ].join('\n'),
  );

  const server = await createServer({
    root,
    configFile: false,
    logLevel: 'silent',
    ...viteFinal(
      {},
      {
        configDir: join(root, '.storybook'),
        configFile: '../custom-system.ts',
      },
    ),
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  const preview = async () =>
    (
      await server.environments.client.transformRequest(
        'virtual:zerospin-storybook-models',
      )
    )?.code;
  const source = (attribute: string) =>
    [
      "import * as sdk from '@zerospin/sdk';",
      "import { fieldName } from 'shared-models';",
      "const item = sdk.defineModel({ name: 'item', abbreviation: 'itm' });",
      `export const model = sdk.makeModelVersion(item, { version: 1, attributes: { ${attribute}: sdk.primitives.text(), [fieldName]: sdk.primitives.boolean() }, indexes: [] });`,
    ].join('\n');
  const edit = async (contents: string, event: 'change' | 'add' = 'change') => {
    await writeFile(declaration, contents);
    server.watcher.emit(event, declaration);
  };
  try {
    expect(await preview()).toContain('"data":null');
    expect(await preview()).toContain('@authored/model');
    await edit(source('description'), 'add');
    await vi.waitFor(async () =>
      expect(await preview()).toContain('"description"'),
    );
    expect(await preview()).toContain('"archived"');
    await writeFile(linkedEntry, 'export const fieldName = "closed"');
    server.watcher.emit('change', linkedEntry);
    await vi.waitFor(async () => expect(await preview()).toContain('"closed"'));
    await edit(broken);
    await vi.waitFor(async () =>
      expect(await preview()).toContain('Repair the declaration'),
    );
    expect(await preview()).toContain('"description"');
    await edit(source('title'));
    await vi.waitFor(async () => expect(await preview()).toContain('"title"'));
    expect(await preview()).toContain('"error":null');
    const config = await readFile(configFile, 'utf8');
    await writeFile(
      configFile,
      config.replace('export default sdk.makeConfig(', 'export default ('),
    );
    server.watcher.emit('change', configFile);
    await vi.waitFor(async () =>
      expect(await preview()).toContain('Invalid Zerospin config'),
    );
    expect(await preview()).toContain('"title"');
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
}, 15_000);
