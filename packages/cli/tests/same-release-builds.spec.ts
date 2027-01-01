import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdtempDisposable,
  readdir,
  readFile,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { mapValues } from 'es-toolkit';
import { beforeAll, describe, expect, it } from 'vitest';

import { compileWorker } from '../dist/deploy/compileWorker.js';
import type { ILoadedOwnerRelease } from '../dist/deploy/loadReleaseSources.js';
import type { prepareOwnerReleaseWranglerConfig } from '../dist/deploy/utils/writeOwnerReleaseEntrypoint.js';

const resolveDir = fileURLToPath(
  new URL('./fixtures/same-release/', import.meta.url),
);
const wrangler = createRequire(import.meta.url).resolve('wrangler');
const { Miniflare, convertV4MiniflareOptions } =
  createRequire(wrangler)('miniflare');
const service = { serviceName: 'reservations', serviceVersion: 1 };
const hostedSystemId = 'sys_' + '1'.repeat(64);

function workerOptions(workers: object[]) {
  return convertV4MiniflareOptions({
    workers: workers.map(worker => ({
      modules: true,
      compatibilityDate: '2026-10-19',
      compatibilityFlags: ['nodejs_compat'],
      ...worker,
    })),
  });
}

async function writeModules(
  directory: string,
  sources: Record<string, string>,
) {
  const writes = mapValues(sources, (source, file) =>
    writeFile(join(directory, file), source),
  );
  await Promise.all(Object.values(writes));
}

async function packageOwners() {
  await using workspace = await mkdtempDisposable(
    join(resolveDir, '.declarations-'),
  );
  const directory = workspace.path;
  const configPath = join(directory, 'zerospin.config.ts');
  const require = createRequire(import.meta.url);
  await writeModules(directory, {
    'cart.mjs': `
      import * as sdk from '@zerospin/sdk';
      export const cart = sdk.defineModel({ name: 'cart', abbreviation: 'crt' });
      export const cartV1 = sdk.makeModel({ definition: cart, version: 1, attributes: {}, indexes: [] });
    `,
    'addToCart.mjs': `
      import * as sdk from '@zerospin/sdk';
      import { cartV1 } from './cart.mjs';
      export const addToCartV1 = sdk.makeContract({
        definition: sdk.defineAggregateContract('addToCart'),
        version: 1,
        payload: { id: sdk.primitives.id({ abbreviation: 'crt' }) },
        operations: { create: cartV1.operations.create },
        program: ({ payload, operations }) =>
          operations.create({ resourceId: payload.id, attributes: {} }),
      });
    `,
    'checkout.mjs': `
      import * as sdk from '@zerospin/sdk';
      import * as server from '@zerospin/sdk/server';
      import assert from 'node:assert/strict';
      import * as Effect from 'effect/Effect';
      import { cartV1 } from './cart.mjs';
      import { addToCartV1 } from './addToCart.mjs';
      export const checkout = server.makeAggregate({
        definition: sdk.defineAggregate({ name: 'checkout' }),
        version: 1,
        models: { cart: cartV1 },
        actors: {},
        contracts: { addToCart: addToCartV1 },
        scheduledContracts: { addToCart: addToCartV1 },
        onEvaluatedCommand: () => Effect.void,
      });
      assert.equal(checkout.contracts.addToCart, addToCartV1);
      assert.equal(checkout.models.cart, cartV1);
    `,
    'reservation.mjs': `
      import * as sdk from '@zerospin/sdk';
      export const resource = sdk.defineModel({ name: 'reservation', abbreviation: 'rsv' });
      export const reservation = sdk.makeModel({
        definition: resource,
        version: 1, attributes: {
          bookedBy: sdk.primitives.text(),
          ...(typeof WebSocketPair === 'function' ? { venue: sdk.primitives.text() } : {}),
        }, indexes: [],
      });
    `,
    'reservations.mjs': `
      import * as sdk from '@zerospin/sdk';
      import * as server from '@zerospin/sdk/server';
      import { reservation } from './reservation.mjs';
      export const reservations = server.makeService({
        definition: sdk.defineService({ name: 'reservations' }),
        version: 1, models: { reservation },
      });
    `,
    'system.ts': `
      import * as sdk from '@zerospin/sdk/server';
      import { checkout } from './checkout.mjs';
      import { reservations } from './reservations.mjs';
      export const system = sdk.makeSystem({
        name: 'comparison',
        aggregates: { checkout: { releases: { 1: checkout }, scheduleDispatcher: 1 } },
        services: { reservations: { releases: { 1: reservations } } },
      });
    `,
    'zerospin.config.ts': `
      import * as sdk from '@zerospin/sdk/server';
      import { system } from './system';
      export default sdk.makeConfig({ system });
    `,
  });
  // Run the ordinary CLI module loader in Node, outside Vitest's module graph.
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
      import * as NodeFileSystem from '@effect/platform-node-shared/NodeFileSystem';
      import * as NodePath from '@effect/platform-node-shared/NodePath';
      import * as Effect from 'effect/Effect';
      import * as Layer from 'effect/Layer';
      import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
      import { makeWranglerConfig } from ${JSON.stringify(new URL('../dist/makeWranglerConfig.js', import.meta.url).href)};
      import { loadZerospinProject } from ${JSON.stringify(new URL('../dist/deploy/loadZerospinConfigFn.js', import.meta.url).href)};
      import { prepareOwnerReleaseWranglerConfig } from ${JSON.stringify(new URL('../dist/deploy/utils/writeOwnerReleaseEntrypoint.js', import.meta.url).href)};
      const { config, ownerReleases } = await Effect.runPromise(
        loadZerospinProject({ cwd: process.cwd(), resolveReleaseSources: true }).pipe(Effect.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer))),
      );
      const systemSpec = makeSystemSpec({ system: config.system });
      const stable = makeWranglerConfig({ config, configModulePath: ${JSON.stringify(configPath)}, main: 'stable.js', environment: 'production', instanceId: 'test' });
      stable.vars.ZEROSPIN_SYSTEM_SPEC_HASH = systemSpec.hash;
      const workers = await Promise.all(ownerReleases.map(async loaded => ({
        loaded,
        worker: await prepareOwnerReleaseWranglerConfig({
          ...loaded, config, directory: process.cwd(), stable,
          frameworkMain: 'aggregateName' in loaded.release
            ? ${JSON.stringify(require.resolve('@zerospin/owner-release-worker/AggregateReleaseWorker'))}
            : ${JSON.stringify(require.resolve('@zerospin/owner-release-worker/ServiceReleaseWorker'))},
        }),
      })));
      console.log(JSON.stringify({ systemSpec, workers, instance: stable.name, stableBindings: stable.durable_objects.bindings }));
    `,
    ],
    { cwd: directory },
  );
  const loaded: {
    systemSpec: { hash: string };
    instance: string;
    stableBindings: { name: string }[];
    workers: {
      loaded: ILoadedOwnerRelease;
      worker: Awaited<ReturnType<typeof prepareOwnerReleaseWranglerConfig>>;
    }[];
  } = JSON.parse(stdout);
  expect(loaded.stableBindings.map(binding => binding.name)).toEqual([
    'SYSTEM_REPO',
    'AGGREGATE_CHAIN',
    'SERVICE_CHAIN',
    'SERVICE_ACTOR_CHAIN',
    'SERVICE_ACTOR_EXPOSED_ARCHIVE',
  ]);
  const serviceChain = { className: 'ServiceChain', useSQLite: true };
  const owners = [];
  for (const {
    loaded: { release },
    worker,
  } of loaded.workers) {
    expect(
      worker.durable_objects.bindings
        .filter(binding => 'script_name' in binding)
        .map(binding => binding.name),
    ).toEqual([
      'SYSTEM_REPO',
      'AGGREGATE_CHAIN',
      'SERVICE_CHAIN',
      ...('serviceName' in release ? ['SERVICE_ACTOR_CHAIN'] : []),
    ]);
    const script = await compileWorker({
      entrypoint: worker.main,
      projectDirectory: directory,
      workerName: worker.name,
    });
    owners.push({
      name: worker.name,
      script,
      durableObjects: Object.fromEntries(
        worker.durable_objects.bindings.map(binding => [
          binding.name,
          {
            className: binding.class_name,
            useSQLite: true,
            ...('script_name' in binding
              ? { scriptName: binding.script_name }
              : {}),
          },
        ]),
      ),
      bindings: {
        ...worker.vars,
        ZEROSPIN_VERSION_METADATA: { id: 'new-build' },
      },
    });
  }
  const flare = new Miniflare(
    workerOptions([
      {
        name: loaded.instance,
        durableObjects: {
          SYSTEM_REPO: { className: 'SystemRepo', useSQLite: true },
          SERVICE_CHAIN: serviceChain,
          AGGREGATE_CHAIN: { className: 'AggregateChain', useSQLite: true },
          SERVICE_ACTOR_CHAIN: {
            className: 'ServiceActorChain',
            useSQLite: true,
          },
        },
        script: await readFile(join(resolveDir, 'probe.mjs'), 'utf8'),
        serviceBindings: {
          CHECKOUT: owners[0]!.name,
          HOSTED: 'hosted',
          RESERVATIONS: owners[1]!.name,
        },
      },
      ...owners,
      {
        name: 'hosted',
        script: owners[1]!.script,
        durableObjects: {
          SERVICE_VERSION_REPO: {
            className: 'ServiceVersionRepo',
            useSQLite: true,
          },
          SERVICE_CHAIN: { ...serviceChain, scriptName: loaded.instance },
        },
        serviceBindings: {
          ZEROSPIN_HOSTED_REGISTRATION: {
            name: loaded.instance,
            entrypoint: 'HostedReleaseRegistration',
            props: { systemId: hostedSystemId },
          },
        },
        bindings: {
          ZEROSPIN_SYSTEM_NAME: 'comparison',
          ZEROSPIN_SYSTEM_ID: hostedSystemId,
          ZEROSPIN_OWNER_RELEASE: service,
          ZEROSPIN_VERSION_METADATA: { id: 'new-build' },
          ZEROSPIN_BUILD_SHA256: createHash('sha256')
            .update(owners[1]!.script)
            .digest('hex'),
        },
      },
    ]),
  );
  try {
    const { SYSTEM_REPO, CHECKOUT, RESERVATIONS } = await flare.getBindings(
      loaded.instance,
    );
    const systemId =
      'sys_' + (await SYSTEM_REPO.idFromName('system')).toString();
    const deployment = {
      systemId,
      specHash: loaded.systemSpec.hash,
      versionId: 'new-build',
    };
    return {
      flare,
      CHECKOUT,
      RESERVATIONS,
      deployment,
      ...loaded,
      owners,
      files: await readdir(directory),
    };
  } catch (error) {
    await flare.dispose();
    throw error;
  }
}

describe('packaged owners', () => {
  const checkout = { aggregateName: 'checkout', aggregateVersion: 1 };
  let packaged: Awaited<ReturnType<typeof packageOwners>>;
  beforeAll(async () => {
    packaged = await packageOwners();
    return () => packaged.flare.dispose();
  }, 60_000);

  it('resolves the registered owner exports and scheduled grant in Node', () => {
    expect(packaged.workers.map(({ loaded }) => loaded.release)).toEqual([
      checkout,
      service,
    ]);
    expect(packaged.workers[0]?.loaded.releaseSpec).toMatchObject({
      aggregate: { scheduledContracts: { addToCart: 1 } },
    });
  });

  it('keeps declarations and the System hash out of Worker artifacts', () => {
    const { files, owners, workers, systemSpec } = packaged;
    expect(files.filter(file => file.endsWith('.txt'))).toEqual([]);
    for (const [index, { script }] of owners.entries()) {
      expect(script).not.toContain(systemSpec.hash);
      for (const declaration of [
        systemSpec,
        workers[index]!.loaded.releaseSpec,
      ]) {
        const json = JSON.stringify(declaration);
        expect(script).not.toContain(json);
        expect(script).not.toContain(JSON.stringify(json));
      }
    }
  });

  it('loads the registered Aggregate declaration', async () => {
    const { CHECKOUT, deployment, workers } = packaged;
    const aggregate = await CHECKOUT.getOwnerReleaseDeclaration();
    expect(aggregate.identity).toEqual({ ...deployment, release: checkout });
    expect(aggregate.releaseSpec).toEqual(workers[0]!.loaded.releaseSpec);
  });

  it.each([
    { field: 'systemId', changed: { systemId: 'other' } },
    { field: 'aggregateName', changed: { aggregateName: 'other' } },
    { field: 'aggregateVersion', changed: { aggregateVersion: 2 } },
  ])(
    'refuses an AggregateVersionRepo with a different $field',
    async ({ changed }) => {
      const { systemId } = packaged.deployment;
      const key = { systemId, ...checkout, aggregateId: 'one', ...changed };
      await expect(async () =>
        packaged.CHECKOUT.awaitAggregateStartup(key),
      ).rejects.toThrow(
        'AggregateVersionRepo must belong to this System and owner release',
      );
    },
  );

  it.each(['hosted', 'self-hosted'])(
    'registers the cold %s Service Repo and reads from its direct Chain',
    async placement => {
      const { instance, deployment, flare } = packaged;
      const { SYSTEM_REPO, SERVICE_CHAIN, HOSTED, RESERVATIONS } =
        await flare.getBindings(instance);
      const hosted = placement === 'hosted';
      const systemId = hosted ? hostedSystemId : deployment.systemId;
      const worker = hosted ? HOSTED : RESERVATIONS;
      const startup = await worker.awaitServiceStartup({
        systemId,
        ...service,
      });
      expect(startup.result._tag).toBe('Success');
      const repoName = `svr_${systemId}/reservations/1`;
      expect(
        await SYSTEM_REPO.getByName('system').getRegistration(repoName),
      ).toMatchObject({
        ...(hosted
          ? { versionId: deployment.versionId }
          : { systemSpecHash: deployment.specHash }),
        registration: { repoType: 'ServiceVersionRepo', repoName },
      });
      const chain = SERVICE_CHAIN.getByName(`sc_${systemId}/reservations`);
      expect(await chain.getPageRequest()).toEqual({ afterIndex: 0 });
    },
  );

  it('loads the Service declaration with its workerd-only field', async () => {
    const { RESERVATIONS, deployment, workers } = packaged;
    const reservation = await RESERVATIONS.getOwnerReleaseDeclaration();
    expect(reservation.identity).toEqual({ ...deployment, release: service });
    expect(JSON.stringify(workers[1]!.loaded.releaseSpec)).not.toContain(
      '"venue"',
    );
    expect(JSON.stringify(reservation.releaseSpec)).toContain('"venue"');
  });

  it.each([
    { field: 'systemId', changed: { systemId: 'other' } },
    { field: 'serviceName', changed: { serviceName: 'other' } },
    { field: 'serviceVersion', changed: { serviceVersion: 2 } },
  ])(
    'refuses a ServiceVersionRepo with a different $field',
    async ({ changed }) => {
      const { systemId } = packaged.deployment;
      const key = { systemId, ...service, ...changed };
      await expect(async () =>
        packaged.RESERVATIONS.awaitServiceStartup(key),
      ).rejects.toThrow(
        'ServiceVersionRepo must belong to this System and owner release',
      );
    },
  );
});

it.each([
  {
    description: 'no named release import',
    imports: "import * as releases from './releases.mjs';",
  },
  {
    description: 'a named export for a different release object',
    imports: `import { otherReservations } from './releases.mjs';
      import * as releases from './releases.mjs';`,
  },
])(
  'refuses production project loading with $description',
  async ({ imports }) => {
    await using workspace = await mkdtempDisposable(
      join(resolveDir, '.release-source-'),
    );
    const directory = workspace.path;
    await writeModules(directory, {
      'releases.mjs': `
      import { defineService } from '@zerospin/sdk';
      import { makeService } from '@zerospin/sdk/server';
      const definition = defineService({ name: 'reservations' });
      export const reservations = makeService({ definition, version: 1, models: {} });
      export const otherReservations = makeService({ definition, version: 1, models: {} });
    `,
      'system.ts': `
      import { makeSystem } from '@zerospin/sdk/server';
      ${imports}
      export const system = makeSystem({
        name: 'comparison',
        aggregates: {},
        services: { reservations: { releases: { 1: releases.reservations } } },
      });
    `,
      'zerospin.config.ts': `
      import { makeConfig } from '@zerospin/sdk/server';
      import { system } from './system';
      export default makeConfig({ system });
    `,
    });
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import * as Effect from 'effect/Effect';
      import { loadDeploymentProject } from ${JSON.stringify(new URL('../dist/deploy/utils/loadDeploymentProject.js', import.meta.url).href)};
      const { code, message } = await Effect.runPromise(Effect.flip(loadDeploymentProject()));
      console.log(JSON.stringify({ code, message }));
    `,
      ],
      {
        cwd: directory,
        env: {
          ...process.env,
          DOTENV_CONFIG_QUIET: 'true',
          ZEROSPIN_PUBLISHABLE_KEY: 'test-publishable-key',
          ZEROSPIN_SECRET_KEY: 'test-secret-key',
          ZEROSPIN_INSTANCE_ID: 'test',
        },
      },
    );
    expect(JSON.parse(stdout)).toMatchObject({
      code: 'zerospin-release-source-missing',
      message: `Import the registered release services.reservations.releases[1] as a named export in ${join(directory, 'system.ts')}.`,
    });
  },
);
