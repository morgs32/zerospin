import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type * as StorybookPreset from '@zerospin/storybook/preset';
import { createServer } from 'vite';
import { expect, it } from 'vitest';

import type { IModelDiagramState } from '../src/modelData.js';

// Storybook loads presets in Node. Share the same release constructors as the authored config.
const { viteFinal }: typeof StorybookPreset = createRequire(import.meta.url)(
  '@zerospin/storybook/preset',
);

const config = `
  import * as sdk from '@zerospin/sdk';
  import * as server from '@zerospin/sdk/server';
  import { model } from '@authored/model';
  const release = server.makeAggregate({definition:sdk.defineAggregate({ name: 'list' }),
    version: 1, models: { item: model }, actors: {}
  });
  const system = server.makeSystem({ name: 'demo', aggregates: { list: { releases: { 1: release } } } });
  export default server.makeConfig({ system });
`;
const source = (attribute: string) => `
  import * as sdk from '@zerospin/sdk';
  import { fieldName } from 'shared-models';
  const item = sdk.defineModel({ name: 'item', abbreviation: 'itm' });
  export const model = sdk.makeModel({definition:item,
    version: 1, indexes: [],
    attributes: { ${attribute}: sdk.primitives.text(), [fieldName]: sdk.primitives.boolean() }
  });
`;

it('refreshes aliased and linked models, keeping the last valid preview through failures', async () => {
  await using fixture = await fs.mkdtempDisposable(
    join(tmpdir(), 'zerospin-storybook-'),
  );
  const root = await fs.realpath(fixture.path);
  const configFile = join(root, 'custom-system.ts');
  const declaration = join(root, 'model.ts');
  const linked = join(root, 'shared-models');
  const linkedEntry = join(linked, 'model.js');
  const modules = join(root, 'node_modules');
  await fs.mkdir(linked);
  await fs.mkdir(modules);
  await fs.symlink(linked, join(modules, 'shared-models'), 'dir');
  await fs.symlink(
    join(import.meta.dirname, '../node_modules/@zerospin'),
    join(modules, '@zerospin'),
    'dir',
  );
  await fs.writeFile(
    join(linked, 'package.json'),
    '{"name":"shared-models","type":"module","exports":"./model.js"}',
  );
  await fs.writeFile(linkedEntry, 'export const fieldName = "archived"');
  await fs.writeFile(
    join(root, 'tsconfig.json'),
    '{"compilerOptions":{"paths":{"@authored/*":["./*"]}}}',
  );
  await fs.writeFile(configFile, config);

  const configDir = join(root, '.storybook');
  const server = await createServer({
    root,
    configFile: false,
    logLevel: 'silent',
    ...viteFinal({}, { configDir, configFile: '../custom-system.ts' }),
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  const moduleId = 'virtual:zerospin-storybook-models';
  const preview = async () => {
    const result = await server.environments.client.transformRequest(moduleId);
    if (!result) throw new Error('Missing Storybook model module');
    const module: { default: IModelDiagramState } = await import(
      `data:text/javascript,${encodeURIComponent(result.code)}`
    );
    const { data, error } = module.default;
    return {
      error,
      fields: data && data.aggregates.list?.item?.[1]?.attributes,
    };
  };
  try {
    expect(await preview()).toEqual({
      error: expect.stringContaining('@authored/model'),
      fields: null,
    });
    await fs.writeFile(declaration, source('description'));
    server.watcher.emit('add', declaration);
    await expect
      .poll(preview)
      .toEqual({ error: null, fields: ['archived', 'description'] });

    await fs.writeFile(linkedEntry, 'export const fieldName = "closed"');
    server.watcher.emit('change', linkedEntry);
    const fields = ['closed', 'description'];
    await expect.poll(preview).toEqual({ error: null, fields });

    await fs.writeFile(
      declaration,
      'throw new Error("Repair the declaration")',
    );
    server.watcher.emit('change', declaration);
    await expect
      .poll(preview)
      .toEqual({ error: 'Repair the declaration', fields });

    await fs.writeFile(declaration, source('title'));
    server.watcher.emit('change', declaration);
    const repaired = ['closed', 'title'];
    await expect.poll(preview).toEqual({ error: null, fields: repaired });

    await fs.writeFile(configFile, config.replace('server.makeConfig', ''));
    server.watcher.emit('change', configFile);
    await expect.poll(preview).toEqual({
      error: `Invalid Zerospin config at ${configFile}. Export the result of makeConfig({ system }).`,
      fields: repaired,
    });
  } finally {
    await server.close();
  }
}, 15_000);
