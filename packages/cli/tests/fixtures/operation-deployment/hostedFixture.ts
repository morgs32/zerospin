import { Buffer } from 'node:buffer';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import {
  getOwnerReleaseBindingName,
  SYSTEM_WORKER_STORAGE_LAYOUT,
} from '@zerospin/core/system/ownerReleaseDeployment';
import { expect } from 'vitest';

import type { ICloudBundle } from '../../../dist/deploy/sendCloudBundle.js';

const require = createRequire(import.meta.url);
const { Miniflare, convertV4MiniflareOptions } = createRequire(
  require.resolve('wrangler'),
)('miniflare');
const fixture = new URL('./', import.meta.url);
const declarations = new URL(
  '../../../../system-worker/tests/service-external-delivery/',
  import.meta.url,
);
export const secretKey = 'sk_dev';
const digest = (value: string | Buffer) =>
  createHash('sha256').update(value).digest('hex');

function workerModules(sources: Record<string, string>) {
  return Object.entries(sources).map(([path, contents]) => ({
    type: 'ESModule',
    path,
    contents,
  }));
}

const rootNamespaces = {
  SYSTEM_REPO: { className: 'SystemRepo', useSQLite: true },
  SERVICE_CHAIN: { className: 'ServiceChain', useSQLite: true },
  AGGREGATE_CHAIN: { className: 'AggregateChain', useSQLite: true },
};
const serviceNamespaces = {
  SERVICE_VERSION_REPO: { className: 'ServiceVersionRepo', useSQLite: true },
  SERVICE_VERSION_ARCHIVE: {
    className: 'ServiceVersionArchive',
    useSQLite: true,
  },
  SERVICE_VERSION_CHAIN: { className: 'ServiceVersionChain', useSQLite: true },
  SERVICE_ACTOR_VERSION_REPO: {
    className: 'ServiceActorVersionRepo',
    useSQLite: true,
  },
};

const aggregateNamespaces = {
  AGGREGATE_VERSION_REPO: {
    className: 'AggregateVersionRepo',
    useSQLite: true,
  },
  AGGREGATE_VERSION_ARCHIVE: {
    className: 'AggregateVersionArchive',
    useSQLite: true,
  },
  AGGREGATE_VERSION_CHAIN: {
    className: 'AggregateVersionChain',
    useSQLite: true,
  },
  AGGREGATE_ACTOR_VERSION_REPO: {
    className: 'AggregateActorVersionRepo',
    useSQLite: true,
  },
};

/** Stage the real CLI's exact owner bundles before either catalog commit. */
export async function stageDeployments(
  cleanup: AsyncDisposableStack,
  directory: string,
) {
  const pendingDeployments = [
    Promise.withResolvers<IDeployment>(),
    Promise.withResolvers<IDeployment>(),
  ];
  const publish = [
    Promise.withResolvers<IReceipt | undefined>(),
    Promise.withResolvers<IReceipt | undefined>(),
  ];
  const relay = createServer(async (request, response) => {
    try {
      const version = request.url === '/v1/deploy' ? 0 : 1;
      expect(request.method).toBe('POST');
      expect(request.url).toBe('/v' + (version + 1) + '/deploy');
      expect(request.headers.authorization).toBe('Bearer ' + secretKey);
      const attemptId = request.headers['idempotency-key'];
      if (typeof attemptId !== 'string') throw new Error('Missing attempt ID');
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const bundle: ICloudBundle = JSON.parse(body.toString());
      expect(bundle.bundleVersion).toBe(3);
      pendingDeployments[version]!.resolve({ attemptId, bundle });
      const receipt = await publish[version]!.promise;
      if (!receipt) return;
      response.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          attemptId,
          sha256: digest(body),
          ...receipt,
        }),
      );
    } catch (error) {
      for (const pending of pendingDeployments) pending.reject(error);
      response.writeHead(500).end();
    }
  });
  cleanup.adopt(relay, server => {
    for (const result of publish) result.resolve(undefined);
    server.closeAllConnections();
    server.close();
  });
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  const address = relay.address();
  if (!address || typeof address === 'string') {
    throw new Error('Missing deployment relay address');
  }
  const stop = new globalThis.AbortController();
  const deploy = async (version: number) => {
    const cwd = join(directory, 'v' + version);
    await writeProject(cwd, version);
    return promisify(execFile)(
      process.execPath,
      [
        fileURLToPath(new URL('../../../dist/cli.js', import.meta.url)),
        'cloud',
        'deploy',
      ],
      {
        cwd,
        env: {
          PATH: process.env.PATH,
          CI: '1',
          ZEROSPIN_API_URL: `http://127.0.0.1:${address.port}/v${version}`,
          ZEROSPIN_SECRET_KEY: secretKey,
        },
        signal: stop.signal,
        timeout: 100_000,
      },
    ).catch((error: unknown) => {
      if (error instanceof Error && 'stdout' in error) {
        throw new Error(`CLI deployment V${version}: ${String(error.stdout)}`, {
          cause: error,
        });
      }
      throw error;
    });
  };
  const firstCli = deploy(1);
  const nextCli = deploy(2);
  const cliExitedEarly = (cli: typeof firstCli) =>
    cli.then(() => {
      throw new Error('CLI reported success before deployment was published');
    });
  cleanup.defer(async () => {
    stop.abort();
    await Promise.allSettled([firstCli, nextCli]);
  });
  const [first, next] = await Promise.race([
    Promise.all(pendingDeployments.map(item => item.promise)),
    cliExitedEarly(firstCli),
    cliExitedEarly(nextCli),
  ]);
  if (!first || !next) throw new Error('Expected both CLI submissions');

  async function confirm(receipt: IReceipt, previousOrder: number) {
    publish[previousOrder]!.resolve(receipt);
    const completed = previousOrder === 0 ? firstCli : nextCli;
    expect((await completed).stdout).toContain(receipt.deploymentId);
  }
  return { first, next, confirm };
}

/** Install one fixture-local Instance with independent namespaces and provider state. */
export async function startInstance(
  cleanup: AsyncDisposableStack,
  directory: string,
  stable: string,
  first: IDeployment,
  next: IDeployment,
) {
  const [
    instanceWrapper,
    ownerWrapper,
    routing,
    { javascript: instanceRuntime },
  ] = await Promise.all([
    readFile(new URL('instance.mjs', fixture), 'utf8'),
    readFile(new URL('owner.mjs', fixture), 'utf8'),
    readFile(new URL('routing.mjs', fixture), 'utf8'),
    import(import.meta.resolve('@zerospin/system-worker/InstanceWorker')),
  ]);
  const installed = new Map(
    next.bundle.modules.map(module => [
      getOwnerReleaseBindingName(module),
      module,
    ]),
  );
  for (const module of first.bundle.modules) {
    expect(installed.get(getOwnerReleaseBindingName(module))?.javascript).toBe(
      module.javascript,
    );
  }
  const bucketName = stable + '-provider';
  const common = {
    compatibilityDate: '2026-10-19',
    compatibilityFlags: ['nodejs_compat', 'enable_request_signal'],
    r2Buckets: { PINNED_PROVIDER: bucketName },
  };
  const instance = {
    ...common,
    name: stable,
    modules: workerModules({
      'instance-wrapper.mjs': instanceWrapper,
      'instance-runtime.mjs': instanceRuntime,
    }),
    durableObjects: rootNamespaces,
    bindings: {
      ZEROSPIN_ENVIRONMENT: 'dev',
      ZEROSPIN_SYSTEM_NAME: first.bundle.systemSpec.systemName,
      ZEROSPIN_STORAGE_LAYOUT: SYSTEM_WORKER_STORAGE_LAYOUT,
      ZEROSPIN_PUBLISHABLE_KEY: 'pk_dev',
      ZEROSPIN_SECRET_KEY: secretKey,
      ZEROSPIN_HOSTED_DEPLOYMENT_KEY: 'fixture-deployment',
      ZEROSPIN_VERSION_METADATA: { id: stable },
    },
  };
  const options = (workers: object[]) =>
    convertV4MiniflareOptions({
      workers,
      resourcePersistencePath: directory,
    });
  const active = new Miniflare(options([instance]));
  cleanup.adopt(active, runtime => runtime.dispose());
  const systemRepo = await active.getDurableObjectNamespace(
    'SYSTEM_REPO',
    stable,
  );
  const systemId = 'sys_' + systemRepo.idFromName('system').toString();
  const pins = [...installed].map(([name, module]) => {
    const { javascript, ...release } = module;
    return {
      name,
      javascript,
      pin: {
        release,
        buildSha256: digest(javascript),
        installationId: randomUUID(),
        versionId: name + '-test-build',
        namespaceIds: { Repo: name + '-test-repo' },
      },
    };
  });
  const ownerBindings = Object.fromEntries(
    pins.map(({ name }) => [name, stable + '-' + name]),
  );
  const routingWorker = stable + '-routing';
  const hostedRouting = {
    name: routingWorker,
    entrypoint: 'Routing',
    props: {
      releases: pins.map(({ name, pin }) => ({ name, release: pin.release })),
    },
  };
  await active.setOptions(
    options([
      {
        ...instance,
        serviceBindings: {
          INSTANCE: stable,
          ZEROSPIN_HOSTED_INSTANCE_ROUTING: hostedRouting,
        },
      },
      {
        ...common,
        name: routingWorker,
        modules: workerModules({ 'routing.mjs': routing }),
        serviceBindings: ownerBindings,
      },
      ...pins.map(({ name, javascript, pin }) => ({
        ...common,
        name: ownerBindings[name],
        modules: workerModules(
          'serviceName' in pin.release
            ? { 'owner-wrapper.mjs': ownerWrapper, 'release.mjs': javascript }
            : { 'release.mjs': javascript },
        ),
        durableObjects: {
          ...('serviceName' in pin.release
            ? serviceNamespaces
            : aggregateNamespaces),
          ...Object.fromEntries(
            Object.entries(rootNamespaces).map(([key, value]) => [
              key,
              { ...value, scriptName: stable },
            ]),
          ),
        },
        bindings: {
          ZEROSPIN_SYSTEM_NAME: first.bundle.systemSpec.systemName,
          ZEROSPIN_SYSTEM_ID: systemId,
          ZEROSPIN_OWNER_RELEASE: pin.release,
          ZEROSPIN_BUILD_SHA256: pin.buildSha256,
          ZEROSPIN_VERSION_METADATA: { id: pin.versionId },
        },
        serviceBindings: {
          ZEROSPIN_HOSTED_REGISTRATION: {
            name: stable,
            entrypoint: 'Registration',
            props: {
              release: pin.release,
              buildSha256: pin.buildSha256,
              installationId: pin.installationId,
            },
          },
          INSTANCE_ROUTER: {
            name: stable,
            entrypoint: 'InstanceRouter',
            props: pin.release,
          },
          ZEROSPIN_HOSTED_INSTANCE_ROUTING: hostedRouting,
        },
      })),
    ]),
  );
  const origin = (await active.ready).origin;
  for (const { name, pin } of pins) {
    const worker = await active.getWorker(ownerBindings[name]);
    expect(await worker.getHostedReleaseIdentity()).toEqual({
      release: pin.release,
      buildSha256: pin.buildSha256,
      versionId: pin.versionId,
    });
  }
  const hostedDeployment = async (body: object) => {
    const response = await fetch(new URL('/__fixture/deployment', origin), {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(await response.text());
    return response.json();
  };
  const activate = async (submission: IDeployment, previousOrder: number) => {
    const { attemptId, bundle } = submission;
    const attempt = { attemptId, acceptanceOrder: previousOrder + 1 };
    const selected = bundle.modules.map(module => {
      const name = getOwnerReleaseBindingName(module);
      const match = pins.find(item => item.name === name);
      if (!match) throw new Error('Missing installed release ' + name);
      expect(match.pin.buildSha256).toBe(digest(module.javascript));
      return match.pin;
    });
    expect(
      await hostedDeployment({
        action: 'begin',
        ...attempt,
        spec: bundle.systemSpec,
        modules: selected.map(({ release, buildSha256 }) => ({
          release,
          buildSha256,
        })),
        expectedServingOrder: previousOrder,
        expectedCatalogOrder: previousOrder,
      }),
    ).toMatchObject({ status: 'ready' });
    const activated = await hostedDeployment({
      action: 'commit',
      ...attempt,
      pins: selected,
    });
    expect(activated).toMatchObject({
      status: 'complete',
      outcome: 'activated',
      deploymentId: expect.any(String),
      servingOrder: attempt.acceptanceOrder,
    });
    if (
      typeof activated !== 'object' ||
      activated === null ||
      !('deploymentId' in activated) ||
      typeof activated.deploymentId !== 'string' ||
      !('servingDeploymentId' in activated) ||
      typeof activated.servingDeploymentId !== 'string'
    ) {
      throw new Error('Missing serving deployment ID');
    }
    const { deploymentId, servingDeploymentId } = activated;
    expect(servingDeploymentId).toBe(deploymentId);
    expect(await hostedDeployment({ action: 'read' })).toMatchObject({
      servingDeploymentId,
      servingAttemptId: attemptId,
      pins: selected,
    });
    return { status: 'activated', deploymentId, servingDeploymentId } as const;
  };

  return { active, activate, origin, ownerBindings, systemId };
}

interface IReceipt {
  status: 'activated';
  deploymentId: string;
  servingDeploymentId: string;
}

interface IDeployment {
  attemptId: string;
  bundle: ICloudBundle;
}

async function writeProject(cwd: string, version: number) {
  await mkdir(cwd);
  const imports = (files: string[]) =>
    files
      .map(
        name =>
          `import { ${name} } from ${JSON.stringify(fileURLToPath(new URL(name + '.ts', declarations)))};`,
      )
      .join('\n');
  await Promise.all([
    writeFile(
      join(cwd, 'zerospin.config.ts'),
      `
      import { makeConfig } from '@zerospin/core/system/make/makeConfig';
      import { system } from './system.ts';
      export default makeConfig({ system });
    `,
    ),
    writeFile(
      join(cwd, 'system.ts'),
      `
      import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
      import { accountV1 } from ${JSON.stringify(fileURLToPath(new URL('../declarations/aggregates/accountV1.ts', declarations)))};
      ${imports(version === 1 ? ['reservationsV1', 'usersV1'] : ['reservationsV1', 'reservationsV2', 'usersV1', 'usersV2'])}
      export const system = makeSystem({
        name: 'service-publication',
        aggregates: { account: { releases: { 1: accountV1 } } },
        services: {
          reservations: { releases: { 1: reservationsV1${version === 2 ? ', 2: reservationsV2' : ''} } },
          users: { releases: { 1: usersV1${version === 2 ? ', 2: usersV2' : ''} } },
        },
      });
    `,
    ),
  ]);
}
