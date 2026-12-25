import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFile,
  mkdtempDisposable,
  readdir,
  readFile,
  realpath,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import {
  getOwnerReleaseBindingName,
  SYSTEM_WORKER_STORAGE_LAYOUT,
} from '@zerospin/core/system/ownerReleaseDeployment';
import { mapValues } from 'es-toolkit';
import { build } from 'esbuild';
import { beforeAll, describe, expect, it } from 'vitest';

import { compileWorker } from '../dist/deploy/compileWorker.js';
import type {
  ILoadedAgentRelease,
  ILoadedOwnerRelease,
} from '../dist/deploy/loadReleaseSources.js';
import { compileAgentWorker } from '../dist/deploy/utils/writeAgentWorkerEntrypoint.js';
import type { prepareOwnerReleaseWranglerConfig } from '../dist/deploy/utils/writeOwnerReleaseEntrypoint.js';
import { makeDevelopmentAgentEntrypoint } from '../dist/dev/makeDevelopmentAgentEntrypoint.js';

const resolveDir = fileURLToPath(
  new URL('./fixtures/same-release/', import.meta.url),
);
const wrangler = createRequire(import.meta.url).resolve('wrangler');
const { Miniflare, convertV4MiniflareOptions } =
  createRequire(wrangler)('miniflare');
const service = { serviceName: 'reservations', serviceVersion: 1 };
const inventory = { serviceName: 'inventory', serviceVersion: 1 };

function workerOptions(workers: object[], resourcePersistencePath?: string) {
  return convertV4MiniflareOptions({
    resourcePersistencePath,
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

async function bundle(entrypoint: string) {
  const { outputFiles } = await build({
    entryPoints: [entrypoint],
    write: false,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    conditions: ['workerd', 'worker'],
    external: ['node:*', 'cloudflare:*'],
  });
  return outputFiles[0]!.text;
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
      export const addToCartV1 = sdk.makeContract({ definition: sdk.defineAggregateContract('addToCart'), version: 1, payload: {} });
    `,
    'remind.mjs': `
      import * as sdk from '@zerospin/sdk';
      import { cart } from './cart.mjs';
      export const remind = sdk.makeContract({ definition: sdk.defineAggregateContract('remind'), version: 1, resource: cart });
    `,
    'systemActor.mjs': `
      import * as sdk from '@zerospin/sdk';
      import * as server from '@zerospin/sdk/server';
      import { cartV1 } from './cart.mjs';
      import { addToCartV1 } from './addToCart.mjs';
      const db = sdk.makeQueryDbVersion({ models: { cart: cartV1 } });
      export const systemActor = server.makeActor({
        definition: server.defineAggregateActor({ name: 'system' }),
        version: 1,
        db,
        selections: { cart: db.findMany(cartV1) },
        contracts: { addToCart: addToCartV1 },
      });
    `,
    'checkout.mjs': `
      import * as sdk from '@zerospin/sdk';
      import * as server from '@zerospin/sdk/server';
      import assert from 'node:assert/strict';
      import { cartV1 } from './cart.mjs';
      import { addToCartV1 } from './addToCart.mjs';
      import { remind } from './remind.mjs';
      import { systemActor } from './systemActor.mjs';
      export const checkout = server.makeAggregate({
        definition: sdk.defineAggregate({ name: 'checkout' }),
        version: 1,
        actors: { system: systemActor },
        models: { cart: cartV1 },
        contracts: { remind },
      });
      assert.equal(checkout.actors.system, systemActor);
      assert.equal(checkout.actors.system.contracts.addToCart, addToCartV1);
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
    'expire.mjs': `
      import * as sdk from '@zerospin/sdk';
      import { resource } from './reservation.mjs';
      export const expire = sdk.makeContract({ definition: sdk.defineServiceContract('expire'), version: 1, resource });
    `,
    'reservations.mjs': `
      import * as sdk from '@zerospin/sdk';
      import * as server from '@zerospin/sdk/server';
      import { reservation } from './reservation.mjs';
      import { expire } from './expire.mjs';
      export const reservations = server.makeService({
        definition: sdk.defineService({ name: 'reservations' }),
        version: 1, models: { reservation }, contracts: { expire },
      });
    `,
    'remindersV2.mjs': `
      import * as sdk from '@zerospin/sdk/server';
      import { cartV1 } from './cart.mjs';
      import { remind } from './remind.mjs';
      export const remindersV2 = sdk.makeAggregateAgentRelease({
        aggregateName: 'checkout', aggregateVersion: 1, agentName: 'reminders', agentVersion: 2,
        commandSchedules: { remind: {contract:remind,model:cartV1,fields:[],dueAt:()=>null} },
      });
    `,
    'expiryV3.mjs': `
      import * as sdk from '@zerospin/sdk/server';
      import { reservation } from './reservation.mjs';
      import { expire } from './expire.mjs';
      export const expiryV3 = sdk.makeServiceAgentRelease({
        serviceName: 'reservations', serviceVersion: 1, agentName: 'expiry', agentVersion: 3,
        commandSchedules: { expire: {contract:expire,model:reservation,fields:[],dueAt:()=>null} },
      });
    `,
    'system.ts': `
      import * as sdk from '@zerospin/sdk/server';
      import { remindersV2 } from './remindersV2.mjs';
      import { expiryV3 } from './expiryV3.mjs';
      import { checkout } from './checkout.mjs';
      import { reservations } from './reservations.mjs';
      export const system = sdk.makeSystem({
        name: 'comparison',
        aggregates: { checkout: { releases: { 1: checkout }, agents: { reminders: remindersV2 } } },
        services: { reservations: { releases: { 1: reservations }, agents: { expiry: expiryV3 } } },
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
      const { config, ownerReleases, agentReleases } = await Effect.runPromise(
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
      console.log(JSON.stringify({ systemSpec, workers, agentReleases }));
    `,
    ],
    { cwd: directory },
  );
  const loaded: {
    systemSpec: { hash: string };
    agentReleases: ILoadedAgentRelease[];
    workers: {
      loaded: ILoadedOwnerRelease;
      worker: Awaited<ReturnType<typeof prepareOwnerReleaseWranglerConfig>>;
    }[];
  } = JSON.parse(stdout);
  const catalog = { className: 'Catalog', useSQLite: true };
  const devMain = join(directory, 'development.mjs');
  await writeFile(
    devMain,
    makeDevelopmentAgentEntrypoint(
      require.resolve('@zerospin/agent-worker/AgentWorker'),
      configPath,
    ),
  );
  const aggregateRepo = { className: 'AggregateAgentRepo', useSQLite: true };
  const serviceRepo = { className: 'ServiceAgentRepo', useSQLite: true };
  const agents = [];
  for (const { release } of loaded.agentReleases) {
    const entrypoint = join(directory, release.agentName + '.mjs');
    const script = await compileAgentWorker({
      directory,
      entrypoint,
      workerName: release.agentName,
      agentReleases: loaded.agentReleases,
      agent: release,
    });
    agents.push({
      name: release.agentName,
      script,
      durableObjects:
        'aggregateName' in release
          ? { AGGREGATE_AGENT_REPO: aggregateRepo }
          : { SERVICE_AGENT_REPO: serviceRepo },
      bindings: {
        ZEROSPIN_SYSTEM_NAME: 'comparison',
        ZEROSPIN_SYSTEM_SPEC_HASH: loaded.systemSpec.hash,
        ZEROSPIN_VERSION_METADATA: { id: 'agent-build' },
        ZEROSPIN_BUILD_SHA256: createHash('sha256')
          .update(script)
          .digest('hex'),
      },
    });
  }
  const owners = [];
  for (const { worker } of loaded.workers) {
    const script = await compileWorker({
      entrypoint: worker.main,
      projectDirectory: directory,
      workerName: worker.name,
    });
    owners.push({
      name: worker.name,
      script,
      durableObjects: { SYSTEM_REPO: { ...catalog, scriptName: 'probe' } },
      bindings: {
        ...worker.vars,
        ZEROSPIN_VERSION_METADATA: { id: 'new-build' },
      },
    });
  }
  const flare = new Miniflare(
    workerOptions([
      {
        name: 'probe',
        durableObjects: { SYSTEM_REPO: catalog },
        script:
          "import { DurableObject } from 'cloudflare:workers'; export class Catalog extends DurableObject {}",
        serviceBindings: {
          CHECKOUT: owners[0]!.name,
          RESERVATIONS: owners[1]!.name,
          REMINDERS: 'reminders',
          EXPIRY: 'expiry',
        },
      },
      ...owners,
      ...agents,
      {
        name: 'development',
        script: await bundle(devMain),
        durableObjects: {
          AGGREGATE_AGENT_REPO: aggregateRepo,
          SERVICE_AGENT_REPO: serviceRepo,
        },
      },
    ]),
  );
  try {
    const { SYSTEM_REPO, CHECKOUT, RESERVATIONS, REMINDERS, EXPIRY } =
      await flare.getBindings('probe');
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
      REMINDERS,
      EXPIRY,
      agentEntrypoints: await Promise.all(
        agents.map(({ name }) =>
          readFile(join(directory, name + '.mjs'), 'utf8'),
        ),
      ),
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

  it('resolves the registered owner and Agent exports in Node', () => {
    expect(packaged.workers.map(({ loaded }) => loaded.release)).toEqual([
      checkout,
      service,
    ]);
    expect(packaged.agentReleases).toMatchObject([
      {
        release: { ...checkout, agentName: 'reminders', agentVersion: 2 },
        source: { exportName: 'remindersV2' },
      },
      {
        release: { ...service, agentName: 'expiry', agentVersion: 3 },
        source: { exportName: 'expiryV3' },
      },
    ]);
  });

  it('loads only the selected Agent and binds its pinned identity in workerd', async () => {
    const { REMINDERS, EXPIRY, agentEntrypoints, agentReleases } = packaged;
    for (const [index, worker] of [REMINDERS, EXPIRY].entries()) {
      const { release, source } = agentReleases[index]!;
      const family = 'aggregateName' in release ? 'Aggregate' : 'Service';
      const module = agentEntrypoints[index]!;
      expect(module).toContain(`make${family}AgentWorker({ agentRelease })`);
      expect(module).toContain(`export { ${family}AgentRepo };`);
      expect(module).toContain(JSON.stringify(source.exportName));
      expect(module).not.toMatch(/checkout\.mjs|reservations\.mjs/);
      expect((await worker.getHostedReleaseIdentity()).release).toEqual(
        release,
      );
    }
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

// 1. Hold Alice’s continuation with Bob queued. 2. Interrupt execution before patch acceptance.
// 3. Lose Bob’s acknowledgement and recover both builds. 4. Replay on a cold alarm.
// 5. Block retirement during active reads, then enforce read and replay limits.
it('retains a live Service build for in-flight work while queued work starts on its accepted patch', async () => {
  await using artifacts = await mkdtempDisposable(
    join(resolveDir, '.artifacts-'),
  );
  const directory = artifacts.path;
  const ownerModule = join(directory, 'owner.mjs');
  await copyFile(join(resolveDir, 'owner.mjs'), ownerModule);
  async function buildArtifact(name: string, patched: boolean) {
    const { outputFiles } = await build({
      entryPoints: [join(resolveDir, 'bookings.mjs')],
      write: false,
      bundle: true,
      packages: 'external',
      format: 'esm',
      target: 'es2022',
      minifySyntax: true,
      define: { 'globalThis.PATCHED': String(patched) },
      external: ['cloudflare:*'],
    });
    const code = outputFiles[0]!.contents;
    await writeFile(join(directory, name), code);
    return createHash('sha256').update(code).digest('hex');
  }
  const first = await buildArtifact('original.mjs', false);
  const second = await buildArtifact('patched.mjs', true);
  expect(first).not.toBe(second);
  const specModule = join(directory, 'spec.mjs');
  await writeFile(
    specModule,
    `
    import * as sdk from '@zerospin/sdk/server';
    import { makeQueryDbVersion, prepareReadQuery } from '@zerospin/core/models/make/makeQueryDbVersion';
    import { inventory, reservations, reservation, hold } from './original.mjs';
    const spec = sdk.makeSystemSpec({ system: sdk.makeSystem({
      name: 'compatible-patch', aggregates: {}, services: {
        reservations: { releases: { 1: reservations }},
        inventory: { releases: { 1: inventory }},
      },
    }) });
    import { DurableObject } from 'cloudflare:workers';
    export class SystemRepo extends DurableObject {}
    export default { fetch(request, env) { return Response.json({ spec, systemId: 'sys_' + env.SYSTEM_REPO.idFromName('system').toString(),
      reservationTable: reservation.table.name, holdTable: hold.table.name,
      query: prepareReadQuery(makeQueryDbVersion({ models: { reservation } }).findMany(reservation)).request,
    }); } };
  `,
  );
  const sqlite = (className: string) => ({ className, useSQLite: true });
  const root = { SYSTEM_REPO: sqlite('SystemRepo') };
  const compiler = new Miniflare(
    workerOptions([
      {
        name: 'stable',
        script: await bundle(specModule),
        durableObjects: root,
      },
    ]),
  );
  const { spec, reservationTable, holdTable, systemId, query } = await compiler
    .dispatchFetch('https://build.invalid')
    .then((response: Response) => response.json())
    .finally(() => compiler.dispose());

  // The second bundle imports the original artifact without rebuilding it.
  const retained = join(directory, 'retained.mjs');
  const originalImport =
    "import { reservations as first } from './original.mjs';";
  await writeFile(
    retained,
    `${originalImport} export const retained = { "${first}": first };`,
  );
  const original = await bundle(ownerModule);
  await writeFile(
    retained,
    `
    ${originalImport}
    import { reservations as second } from './patched.mjs';
    export const retained = { "${first}": first, "${second}": second };
  `,
  );
  const patched = await bundle(ownerModule);
  expect(original).not.toContain(second);
  const pins = [service, inventory].map(release => ({
    systemId,
    release,
    versionId: release.serviceName + '-upload-1',
    specHash: spec.hash,
  }));
  await using storage = await mkdtempDisposable(
    join(await realpath(tmpdir()), 'zerospin-compatible-patch-'),
  );
  let startThrough = 1;
  let holdReplies = true;
  let dropAck = true;
  const readGrant = Promise.withResolvers<void>();
  const heldReadGrants = new Set<string>();
  let holdReadGrants = false;
  let lostAcks = 0;
  let heldReplies = 0;
  const faults = (request: Request) => {
    const path = new URL(request.url).pathname;
    if (holdReadGrants && path.startsWith('/read-grant/')) {
      heldReadGrants.add(path.slice('/read-grant/'.length));
      return readGrant.promise.then(() => new Response(null, { status: 204 }));
    }
    if (path === '/ack' && dropAck) {
      lostAcks++;
      return new Response(null, { status: 503 });
    }
    if (path === '/map' && holdReplies) {
      heldReplies++;
      return new Response(null, { status: 503 });
    }
    if (path.startsWith('/start/') && Number(path.slice(7)) > startThrough) {
      return new Response(null, { status: 503 });
    }
    return new Response(null, { status: 204 });
  };
  const shared = {
    ZEROSPIN_SYSTEM_NAME: spec.systemName,
    ZEROSPIN_SYSTEM_SPEC_HASH: spec.hash,
    ZEROSPIN_STORAGE_LAYOUT: SYSTEM_WORKER_STORAGE_LAYOUT,
  };
  const stable = {
    name: 'stable',
    script: await bundle(join(resolveDir, 'stable.mjs')),
    durableObjects: { ...root, SERVICE_CHAIN: sqlite('ServiceChain') },
    bindings: {
      ...shared,
      ZEROSPIN_VERSION_METADATA: { id: 'stable' },
      ZEROSPIN_HOSTED_SERVICE_BUILDS: true,
      SNAPSHOT: { spec, ownerReleases: pins },
    },
    serviceBindings: {
      FAULTS: faults,
      RESERVATIONS: 'reservations',
      [getOwnerReleaseBindingName(service)]: 'reservations',
      [getOwnerReleaseBindingName(inventory)]: 'inventory',
    },
  };
  const owners = pins.map(pin => ({
    name: pin.release.serviceName,
    script: original,
    durableObjects: {
      SERVICE_VERSION_REPO: sqlite('ServiceVersionRepo'),
      SERVICE_VERSION_CHAIN: sqlite('ServiceVersionChain'),
      SERVICE_VERSION_ARCHIVE: sqlite('ServiceVersionArchive'),
    },
    bindings: {
      ...shared,
      ZEROSPIN_OWNER_RELEASE: pin.release,
      ZEROSPIN_VERSION_METADATA: { id: pin.versionId },
      FAIL_BOOKING: true,
    },
    serviceBindings: {
      FAULTS: faults,
      ZEROSPIN_HOSTED_RELEASE_RPC: {
        name: 'stable',
        entrypoint: 'ReservationReplay',
        props: { systemId, ...pin.release, writable: true },
      },
      ...(pin.release.serviceName === 'reservations'
        ? {
            ZEROSPIN_SERVICE_EXECUTION: {
              name: 'stable',
              entrypoint: 'ReservationExecution',
            },
          }
        : {}),
    },
  }));
  const reservations = owners[0]!;
  const options = (...additional: object[]) =>
    workerOptions([stable, ...owners, ...additional], storage.path);
  let flare = new Miniflare(options());
  const bindings = () => flare.getBindings('stable');
  const table = { tableName: reservationTable };
  const catalog = async () =>
    (await bindings()).SYSTEM_REPO.getByName('system');
  const chain = async (name = 'reservations') =>
    (await bindings()).SERVICE_CHAIN.getByName('sc_' + systemId + '/' + name);
  const repo = async (name: string) =>
    (await flare.getBindings(name)).SERVICE_VERSION_REPO.getByName(
      'svr_' + systemId + '/' + name + '/1',
    );
  const probe = async () =>
    (await bindings()).RESERVATIONS.getOwnerReleaseDeclaration();
  const projectionName = `svr_${systemId}/reservations/1`;
  const repoId = async (worker: string) => {
    const { SERVICE_VERSION_REPO } = await flare.getBindings(worker);
    return (await SERVICE_VERSION_REPO.idFromName(projectionName)).toString();
  };
  const assignment = async (serviceIndex: number) => {
    const db = await catalog();
    return (await db.getServiceExecutionBuild({ ...service, serviceIndex }))
      .result.success;
  };
  const rows = async () => {
    const { RESERVATIONS } = await bindings();
    const { result } = await RESERVATIONS.getServiceVersionRepoTableRows(
      { systemId, ...service },
      table,
    );
    return result.success.rows;
  };
  const registrations = async (repoType: string) => {
    const db = await catalog();
    return (await db.getRepoRegistrations({ repoType })).result.success;
  };
  const holds = async () =>
    (await (await repo('inventory')).getRepoTableRows({ tableName: holdTable }))
      .result.success.rows;
  const poll = { timeout: 15000, interval: 100 };

  try {
    // 1. Alice starts on the original build before the remaining commands queue.
    const { identity: originalIdentity, releaseSpec: originalDeclaration } =
      await probe();
    const retiredRoute = await (
      await bindings()
    ).RESERVATIONS.fetch('https://executor.invalid/__zerospin/owner-release');
    expect(retiredRoute.status).toBe(404);
    expect(originalIdentity).toEqual(pins[0]);
    const initial = await catalog();
    const registration = await initial.registerSystemSpec({
      spec,
      ownerReleases: pins,
    });
    expect(registration.result._tag).toBe('Success');
    const accepted = await initial.acceptServiceBuild({
      ...service,
      specHash: spec.hash,
      buildId: first,
      previousBuildId: null,
    });
    expect(accepted.result.success).toBe(first);
    const bookings = await chain();
    const book = {
      kind: 'actor',
      actorName: 'system',
      actorVersion: 1,
      origin: 'system',
      ...service,
      commandName: 'Book',
      contractVersion: 1,
    };
    const stay = { checkIn: 1000, nights: 2 };
    const alice = await bookings.admitDirectCommand({
      command: {
        ...book,
        payload: JSON.stringify({ ...stay, reservationId: 'rsv_alice' }),
      },
    });
    expect(alice.result.success.serviceIndex).toBe(1);
    await expect.poll(holds, poll).toHaveLength(1);
    await expect.poll(() => heldReplies, poll).toBeGreaterThan(0);
    const originalBooking = { expiresAt: 7201000, bookedBy: 'original' };
    const aliceRow = { ...originalBooking, id: 'rsv_alice' };
    expect(await rows()).toMatchObject([{ ...aliceRow, mappedBy: 'pending' }]);
    const queue = ['rsv_staging', 'rsv_rollback', 'rsv_bob'];
    for (const [index, reservationId] of queue.entries()) {
      const { result } = await bookings.admitDirectCommand({
        command: {
          ...book,
          payload: JSON.stringify({ ...stay, reservationId }),
        },
      });
      expect(result.success.serviceIndex).toBe(index + 2);
    }
    expect(await assignment(4)).toBeNull();
    const bob = { serviceIndex: 4 };
    const admitted = (await bookings.getServiceCommand(bob)).result.success;
    const canonicalId = await repoId('reservations');
    // 2. The new upload still executes the accepted original until publication.
    reservations.script = patched;
    reservations.bindings.ZEROSPIN_VERSION_METADATA = {
      id: 'reservations-upload-2',
    };
    await flare.setOptions(options());
    const { identity: patchedIdentity, releaseSpec: patchedDeclaration } =
      await probe();
    expect(patchedDeclaration).toEqual(originalDeclaration);
    expect(patchedIdentity).toEqual({
      ...pins[0],
      versionId: 'reservations-upload-2',
    });
    expect(await repoId('reservations')).toBe(canonicalId);
    expect(await rows()).toHaveLength(1);
    startThrough = 3;
    const staged = await chain();
    await staged.executeCommandsThrough(2);
    await expect
      .poll(rows, poll)
      .toContainEqual(
        expect.objectContaining({ ...originalBooking, id: 'rsv_staging' }),
      );
    const beforeRollback = await rows();
    const failed = await staged.executeCommandsThrough(3);
    expect(failed.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'service-original-execution-defect' },
    });
    expect(await assignment(3)).toBe(first);
    expect(beforeRollback).toHaveLength(2);
    expect(await rows()).toEqual(beforeRollback);
    expect(await assignment(4)).toBeNull();

    const publish = {
      ...service,
      specHash: patchedIdentity.specHash,
      buildId: second,
      previousBuildId: first,
    };
    const db = await catalog();
    expect((await db.acceptServiceBuild(publish)).result.success).toBe(second);
    expect((await db.acceptServiceBuild(publish)).result.success).toBe(second);
    await flare.dispose();
    reservations.bindings.FAIL_BOOKING = false;
    startThrough = Number.MAX_SAFE_INTEGER;
    flare = new Miniflare(options());
    // 3. Owner history publishes independently of the lost Chain acknowledgement.
    await expect.poll(() => lostAcks, poll).toBeGreaterThan(0);
    const history = (
      await flare.getBindings('reservations')
    ).SERVICE_VERSION_CHAIN.getByName(`svc_${systemId}/reservations/1`);
    const committed = async () =>
      (await history.getEvaluatedCommand(bob)).result.success;
    await expect.poll(committed, poll).toMatchObject({
      ...bob,
      id: admitted.id,
      outcome: { result: { _tag: 'Success' } },
    });
    const evaluated = await committed();
    const pending = await (await chain()).getServiceCommand(bob);
    expect(pending.result.success).toMatchObject({
      id: evaluated.id,
      outcome: null,
    });
    expect(await assignment(4)).toBe(second);
    const corrected = {
      id: 'rsv_bob',
      bookedBy: 'corrected',
      expiresAt: 172801000,
    };
    const afterPatch = await rows();
    expect(afterPatch).toContainEqual(
      expect.objectContaining({ ...originalBooking, id: 'rsv_rollback' }),
    );
    expect(afterPatch).toContainEqual(expect.objectContaining(corrected));

    await flare.dispose();
    dropAck = false;
    holdReplies = false;
    flare = new Miniflare(options());
    const source = await chain();
    expect((await source.executeCommandsThrough(4)).result._tag).toBe(
      'Success',
    );
    const finalized = await source.getServiceCommand(bob);
    expect(finalized.result.success).toMatchObject({
      id: evaluated.id,
      outcome: evaluated.outcome,
    });
    const current = await repo('reservations');
    expect((await current.awaitEvaluatedCommand(bob)).result.success).toEqual(
      evaluated,
    );
    await expect
      .poll(rows, poll)
      .toEqual(
        expect.arrayContaining([
          expect.objectContaining({ ...aliceRow, mappedBy: 'original' }),
          expect.objectContaining({ ...corrected, mappedBy: 'corrected' }),
        ]),
      );
    const publishedRows = await rows();
    expect(publishedRows).toHaveLength(4);
    expect(await holds()).toHaveLength(2);
    const writable = await flare.getBindings('reservations');
    expect(writable.SYSTEM_REPO).toBeUndefined();
    expect(writable.SERVICE_CHAIN).toBeUndefined();
    expect(await registrations('ServiceVersionArchive')).toContainEqual(
      expect.objectContaining({ repoName: `sva_${systemId}/reservations/1/1` }),
    );
    for (const serviceIndex of [5, 6]) {
      const { result } = await source.getServiceCommand({ serviceIndex });
      expect(result.success.commandName).toBe('completeBooking');
    }
    expect(
      (await source.getServiceCommand({ serviceIndex: 7 })).result.success,
    ).toBeNull();
    const stock = await chain('inventory');
    expect(
      (await stock.getServiceCommand({ serviceIndex: 3 })).result.success,
    ).toBeNull();

    // 4. The cold projection has a separate namespace and a read-only replay issuer.
    const replayScope = { systemId, ...service, throughIndex: 0 };
    let alarmReceipts = 0;
    const projection = {
      name: 'cold-reservations',
      script: patched,
      durableObjects: {
        SERVICE_VERSION_REPO: sqlite('ServiceVersionRepo'),
        SERVICE_VERSION_CHAIN: {
          ...sqlite('ServiceVersionChain'),
          scriptName: 'reservations',
        },
      },
      bindings: reservations.bindings,
      serviceBindings: {
        ZEROSPIN_HOSTED_RELEASE_RPC: {
          name: 'stable',
          entrypoint: 'ReservationReplay',
          props: replayScope,
        },
        ALARM_OBSERVER: () => {
          alarmReceipts += 1;
          return new Response(null, { status: 204 });
        },
      },
    };
    await flare.dispose();
    flare = new Miniflare(options(projection));
    const cold = (
      await flare.getBindings('cold-reservations')
    ).SERVICE_VERSION_REPO.getByName(projectionName);
    expect((await cold.getRepoTableRows(table)).result.success.rows).toEqual(
      [],
    );
    const originalRegistration = expect.objectContaining({
      repoName: projectionName,
      tableNames: expect.arrayContaining([reservationTable]),
    });
    expect(await registrations('ServiceVersionRepo')).toContainEqual(
      originalRegistration,
    );
    // The issuer distinguishes the cold projection from other registrations under this name.
    const coldRegistrations = async () =>
      (
        await flare.getBindings('cold-reservations')
      ).ZEROSPIN_HOSTED_RELEASE_RPC.getColdRegistrations();
    expect(await coldRegistrations()).toBeGreaterThan(0);
    await cold.scheduleAlarmForProof(Date.now() + 2500);
    await flare.dispose();

    // Only the alarm signals the observer after registration and bounded replay.
    expect(alarmReceipts).toBe(0);
    replayScope.throughIndex = 6;
    flare = new Miniflare(options(projection));
    await flare.ready;
    await expect.poll(() => alarmReceipts, poll).toBeGreaterThan(0);
    expect(await coldRegistrations()).toBeGreaterThan(0);
    expect(await registrations('ServiceVersionRepo')).toContainEqual(
      originalRegistration,
    );
    const scoped = await flare.getBindings('cold-reservations');
    const recovered = scoped.SERVICE_VERSION_REPO.getByName(projectionName);
    expect(
      (await recovered.getRepoTableRows(table)).result.success.rows,
    ).toEqual(publishedRows);
    expect(scoped.SYSTEM_REPO).toBeUndefined();
    expect(scoped.SERVICE_CHAIN).toBeUndefined();
    const canonical = await repo('reservations');
    const coldId = await repoId('cold-reservations');
    expect(coldId).not.toBe(canonicalId);
    // 5. Both projections must finish reading before retirement.
    holdReadGrants = true;
    const reads = Promise.all([
      canonical.executeServiceQuery(query),
      recovered.executeServiceQuery(query),
    ]);
    const systemRepo = await catalog();
    try {
      await expect
        .poll(() => heldReadGrants, poll)
        .toEqual(new Set([canonicalId, coldId]));
      const { result } = await systemRepo.retireRelease(service);
      const owner = {
        release: service,
        repoType: 'ServiceVersionRepo',
        repoName: projectionName,
        registrationId: expect.any(String),
      };
      expect(result).toEqual({
        _tag: 'Success',
        success: {
          status: 'blocked',
          release: service,
          blockers: expect.arrayContaining([
            {
              ...owner,
              durableObjectId: canonicalId,
              status: 'active',
              reads: [{ method: 'executeServiceQuery', count: 1 }],
            },
            { ...owner, durableObjectId: coldId, status: 'unreachable' },
          ]),
        },
      });
      expect(result.success.blockers).toHaveLength(2);
    } finally {
      readGrant.resolve();
    }
    for (const read of await reads) {
      expect(read.result._tag).toBe('Success');
    }
    expect((await systemRepo.retireRelease(service)).result).toEqual({
      _tag: 'Success',
      success: { status: 'retired', release: service },
    });
    for (const projection of [canonical, recovered]) {
      expect(
        (await projection.executeServiceQuery(query)).result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'owner-release-retired' },
      });
    }
    const subscriber = await recovered.replayCommandsFanoutSubscriber({
      systemId,
      serviceName: 'reservations',
    });
    await expect(async () => subscriber.subscribe(7)).rejects.toThrow(
      'Page outside release replay boundary',
    );
    const capability = await scoped.ZEROSPIN_HOSTED_RELEASE_RPC.getReleaseRpc({
      systemId: 'other',
      serviceName: 'inventory',
    });
    const page = await capability.readReplayPage(0, 1);
    expect(page.result.success.rows).toMatchObject([
      { serviceName: 'reservations', serviceIndex: 1 },
    ]);
    await expect(async () => capability.readReplayPage(0, 7)).rejects.toThrow(
      'Page outside release replay boundary',
    );
    await expect(async () =>
      capability.registerSystemSpec({ spec }),
    ).rejects.toThrow('registerSystemSpec');
  } finally {
    await flare.dispose();
  }
}, 90000);

it('isolates the two Agent Workers when their declarations share a module and barrel exports', async () => {
  await using workspace = await mkdtempDisposable(
    join(tmpdir(), 'zerospin-selected-agent-'),
  );
  const directory = workspace.path;
  await writeModules(directory, {
    'agents.mjs': `
      export const reminders = globalThis.declareRelease("reminders initializer");
      export const expiry = globalThis.declareRelease("expiry initializer");
    `,
    'index.mjs': 'export * from "./agents.mjs";',
    'barrel.mjs': `
      import { reminders } from "./index.mjs";
      export { reminders as remindersV2 };
      export { expiry as expiryV3 } from "./index.mjs";
    `,
    'worker.mjs': 'export { expiryV3 } from "./barrel.mjs";',
  });
  const javascript = await compileWorker({
    projectDirectory: directory,
    entrypoint: join(directory, 'worker.mjs'),
    workerName: 'selected-agent',
    agentSources: ['expiryV3', 'remindersV2'].map(exportName => ({
      modulePath: join(directory, 'barrel.mjs'),
      exportName,
    })),
  });
  expect(javascript).toContain('expiry initializer');
  expect(javascript).not.toContain('reminders initializer');
});
