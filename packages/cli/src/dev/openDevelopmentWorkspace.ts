import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

import {
  getOwnerReleaseBindingName,
  getOwnerReleaseWorkerName,
  OWNER_RELEASE_BINDING_PREFIX,
  type IOwnerReleaseIdentity,
} from '@zerospin/core/system/ownerReleaseDeployment';
import {
  isZerospinError,
  makeZerospinError,
  prettyUnknownFailure,
  type IAnyError,
} from '@zerospin/error';
import type * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';

import { makeSystemWorkerEntrypoint } from '../deploy/utils/makeSystemWorkerEntrypoint.js';
import {
  prepareOwnerReleaseWranglerConfig,
  readPredecessorRelease,
} from '../deploy/utils/writeOwnerReleaseEntrypoint.js';
import {
  configureDevelopmentAgentPlacement,
  developmentAgentBindings,
  getApplicationResourceBindingNames,
  getDevelopmentAgentWorkerName,
  makeAgentWranglerConfig,
  makeWranglerConfig,
} from '../makeWranglerConfig.js';

import type { IDevelopmentOptions } from './devFn.js';
import type { loadDevelopmentProject } from './loadDevelopmentProject.js';
import { makeDevelopmentAgentEntrypoint } from './makeDevelopmentAgentEntrypoint.js';
import { openDevelopmentStorage } from './openDevelopmentStorage.js';
import { preflightDevelopmentAggregateBranches } from './preflightDevelopmentAggregateBranches.js';
import { readDevelopmentOwnerPins } from './readDevelopmentOwnerPins.js';

const require = createRequire(import.meta.url);

type IDevelopmentProject = Effect.Success<
  ReturnType<typeof loadDevelopmentProject>
>;

async function prepareDevelopmentWorkers(
  project: IDevelopmentProject,
  directory: string,
) {
  const { cwd, config, systemSpec, ownerReleases } = project;
  const configModulePath = path.join(cwd, 'zerospin.config.ts');
  const frameworkMain = require.resolve('@zerospin/system-worker/SystemWorker');
  const main = path.join(directory, 'SystemWorker.mjs');
  const base = makeWranglerConfig({
    config,
    main,
    configModulePath,
    environment: 'production',
  });
  const stable = {
    ...base,
    vars: {
      ...base.vars,
      ZEROSPIN_ENVIRONMENT: 'dev' as const,
      ZEROSPIN_LOCAL_DEVELOPMENT: 'true',
      ZEROSPIN_SYSTEM_SPEC_HASH: systemSpec.hash,
      ZEROSPIN_DEV_STARTUP_SPEC_HASH: systemSpec.hash,
    },
  };
  const owners = ownerReleases.map(loaded => ({
    ...loaded,
    binding: {
      binding: getOwnerReleaseBindingName(loaded.release),
      service: getOwnerReleaseWorkerName(stable.name, loaded.release),
    },
  }));
  const bindings = owners.map(owner => owner.binding);
  const bindingsByRelease = new Map(
    bindings.map(binding => [binding.binding, binding]),
  );
  const agentMain = path.join(directory, 'AgentWorker.mjs');
  await fs.writeFile(
    agentMain,
    makeDevelopmentAgentEntrypoint(
      require.resolve('@zerospin/agent-worker/AgentWorker'),
      configModulePath,
    ),
    { mode: 0o600 },
  );
  const agent = {
    ...makeAgentWranglerConfig({
      name: getDevelopmentAgentWorkerName(stable.name),
      localBindings: developmentAgentBindings,
      stable,
      main: agentMain,
      application: config.wrangler,
    }),
    no_bundle: false,
  };
  const ownerConfigs = await Promise.all(
    owners.map(async owner => {
      const releaseConfig = await prepareOwnerReleaseWranglerConfig({
        ...owner,
        directory,
        frameworkMain:
          'aggregateName' in owner.release
            ? require.resolve('@zerospin/owner-release-worker/AggregateReleaseWorker')
            : require.resolve('@zerospin/owner-release-worker/ServiceReleaseWorker'),
        stable,
        config,
      });
      const predecessor = readPredecessorRelease(systemSpec, owner.release);
      const binding =
        predecessor === undefined
          ? undefined
          : bindingsByRelease.get(getOwnerReleaseBindingName(predecessor));
      if (predecessor !== undefined && binding === undefined) {
        throw new Error(
          'Missing predecessor binding for ' + releaseConfig.name + '.',
        );
      }
      return {
        ...releaseConfig,
        services:
          binding === undefined
            ? releaseConfig.services
            : [...releaseConfig.services, binding],
      };
    }),
  );
  await fs.writeFile(
    main,
    makeSystemWorkerEntrypoint(frameworkMain, configModulePath),
    {
      mode: 0o600,
    },
  );
  const systemVars = {
    ...stable.vars,
    ZEROSPIN_SECRET_KEY: 'sk_dev',
    ZEROSPIN_PUBLISHABLE_KEY: 'pk_dev',
  };
  return {
    bootstrap: {
      ...stable,
      vars: { ...systemVars, ZEROSPIN_DEPLOYMENT_BOOTSTRAP: true },
    },
    system: {
      ...configureDevelopmentAgentPlacement(stable),
      workers_dev: true,
      preview_urls: false,
      services: [
        ...(stable.services ?? []),
        ...bindings,
        { binding: 'ZEROSPIN_AGENT_WORKER', service: agent.name },
      ],
      vars: systemVars,
    },
    agent: {
      ...agent,
      services: [
        ...agent.services,
        ...bindings,
        { binding: 'ZEROSPIN_AGENT_WORKER', service: agent.name },
      ],
    },
    owners: ownerConfigs,
  };
}

type IDevelopmentWorkers = Awaited<
  ReturnType<typeof prepareDevelopmentWorkers>
>;
type IDevelopmentWorker =
  | IDevelopmentWorkers['bootstrap' | 'system' | 'agent']
  | IDevelopmentWorkers['owners'][number];

export const openDevelopmentWorkspace = Effect.fn('openDevelopmentWorkspace')(
  function* (
    project: IDevelopmentProject,
    { clean, stateDir, sharedR2 }: IDevelopmentOptions,
    stopped: Deferred.Deferred<void, IAnyError>,
  ) {
    const { cwd, config, wrangler } = project;
    const fileSystem = yield* FileSystem.FileSystem;
    const root = path.join(cwd, '.wrangler', 'zerospin');
    const run = yield* fileSystem.makeDirectory(root, { recursive: true }).pipe(
      Effect.flatMap(() =>
        fileSystem.makeTempDirectoryScoped({
          directory: root,
          prefix: 'dev-config-',
        }),
      ),
      Effect.mapError(cause =>
        makeZerospinError({
          code: 'zerospin-dev-generated-config-write-failed',
          message: 'Failed to prepare the local Wrangler configuration.',
          cause: prettyUnknownFailure(cause),
        }),
      ),
    );
    const prepared = yield* Effect.tryPromise({
      try: async () => {
        const workers = await prepareDevelopmentWorkers(project, run);
        const localBindings = wrangler.unstable_getVarsForDev(
          path.join(cwd, 'zerospin.config.ts'),
          undefined,
          {},
          undefined,
          true,
        );
        for (const name of getApplicationResourceBindingNames(
          config.wrangler ?? {},
        )) {
          if (Object.hasOwn(localBindings, name)) {
            throw makeZerospinError({
              code: 'zerospin-wrangler-dev-binding-conflict',
              message: `Local environment value "${name}" conflicts with a System Wrangler resource binding.`,
            });
          }
        }
        const environment: NodeJS.ProcessEnv = {
          ...process.env,
          CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'true',
          ...(project.registry === undefined
            ? {}
            : { WRANGLER_REGISTRY_PATH: project.registry }),
        };
        const reserved = new Set([
          ...[
            workers.bootstrap,
            workers.system,
            workers.agent,
            ...workers.owners,
          ].flatMap(worker => [
            ...Object.keys(worker.vars),
            ...worker.durable_objects.bindings.map(binding => binding.name),
          ]),
          'ZEROSPIN_AGENT_WORKER',
          'ZEROSPIN_DEV_HISTORY',
          'ZEROSPIN_VERSION_METADATA',
        ]);
        for (const name of Object.keys(environment)) {
          if (
            reserved.has(name) ||
            name.startsWith(OWNER_RELEASE_BINDING_PREFIX)
          ) {
            delete environment[name];
          }
        }
        const secrets = Object.keys(localBindings).filter(name => {
          const value = localBindings[name]?.value;
          if (
            typeof value !== 'string' ||
            reserved.has(name) ||
            name.startsWith(OWNER_RELEASE_BINDING_PREFIX)
          ) {
            return false;
          }
          environment[name] = value;
          return true;
        });
        const telemetrySecrets = Object.values(
          config.telemetry?.otlp?.secretHeaders ?? {},
        ).filter(
          name =>
            typeof environment[name] === 'string' && environment[name] !== '',
        );
        return {
          workers,
          secrets: [...new Set([...secrets, ...telemetrySecrets])],
          telemetrySecrets,
          environment,
        };
      },
      catch: cause =>
        isZerospinError(cause)
          ? cause
          : makeZerospinError({
              code: 'zerospin-dev-config-failed',
              message: 'Failed to prepare the local Worker layout.',
              cause: prettyUnknownFailure(cause),
            }),
    });

    const storageParent = path.resolve(
      cwd,
      stateDir ?? path.join(root, 'dev-worker'),
    );
    const storageRoot = path.join(
      storageParent,
      encodeURIComponent(config.system.name),
    );
    const { history, persistPath } = yield* Effect.tryPromise({
      try: () =>
        openDevelopmentStorage({
          root: storageRoot,
          workerName: prepared.workers.system.name,
          systemName: config.system.name,
          clean,
          sharedR2Root:
            sharedR2 === undefined ? undefined : path.resolve(cwd, sharedR2),
        }),
      catch: cause =>
        makeZerospinError({
          code: clean
            ? 'zerospin-dev-clean-failed'
            : 'zerospin-dev-history-open-failed',
          message: `Failed to open local System storage at ${storageRoot}.`,
          cause: prettyUnknownFailure(cause),
        }),
    });
    yield* Effect.tryPromise({
      try: () =>
        preflightDevelopmentAggregateBranches(
          persistPath,
          prepared.workers.system.name,
          project.systemSpec,
          run,
        ),
      catch: cause =>
        makeZerospinError({
          code: 'zerospin-dev-aggregate-branch-preflight-failed',
          message:
            cause instanceof Error
              ? cause.message
              : prettyUnknownFailure(cause),
        }),
    });

    const { workers, environment, telemetrySecrets, secrets } = prepared;
    const configWriteFailed = (cause: unknown) =>
      makeZerospinError({
        code: 'zerospin-dev-generated-config-write-failed',
        message: 'Failed to write the local Worker configurations.',
        cause: prettyUnknownFailure(cause),
      });
    const writeSpec = (ownerReleases: readonly IOwnerReleaseIdentity[]) =>
      fs.writeFile(
        path.join(run, 'system-spec.txt'),
        JSON.stringify({ spec: project.systemSpec, ownerReleases }),
        { mode: 0o600 },
      );
    const writeConfig = async (
      worker: IDevelopmentWorker,
      required: string[],
      versionId: string,
      specHash = project.systemSpec.hash,
    ) => {
      const { version_metadata: _platformMetadata, ...local } = worker;
      const configPath = path.join(run, worker.name + '.json');
      await fs.writeFile(
        configPath,
        JSON.stringify({
          ...local,
          vars: {
            ...local.vars,
            ZEROSPIN_SYSTEM_SPEC_HASH: specHash,
            ZEROSPIN_VERSION_METADATA: { id: versionId },
            ZEROSPIN_DEV_HISTORY: JSON.stringify(history),
          },
          secrets: { required },
        }),
        { mode: 0o600 },
      );
      return configPath;
    };
    const versionId = randomUUID();
    const bootstrapPath = yield* Effect.tryPromise({
      try: async () => {
        await writeSpec([]);
        return writeConfig(workers.bootstrap, telemetrySecrets, versionId);
      },
      catch: configWriteFailed,
    });
    const { accepted, systemId } = yield* readDevelopmentOwnerPins(
      project,
      { configPaths: [bootstrapPath], persistPath, environment, versionId },
      stopped,
    );
    const acceptedByRelease = new Map(
      accepted.map(pin => [getOwnerReleaseBindingName(pin.release), pin]),
    );
    const owners = workers.owners.map(worker => {
      const release = worker.vars.ZEROSPIN_OWNER_RELEASE;
      const pin = acceptedByRelease.get(
        getOwnerReleaseBindingName(release),
      ) ?? {
        release,
        systemId,
        versionId: randomUUID(),
        specHash: project.systemSpec.hash,
      };
      return { worker, pin };
    });
    const configPaths = yield* Effect.tryPromise({
      try: async () => {
        await writeSpec(owners.map(({ pin }) => pin));
        return Promise.all([
          writeConfig(
            workers.system,
            config.system.api ? secrets : telemetrySecrets,
            randomUUID(),
          ),
          writeConfig(workers.agent, secrets, randomUUID()),
          ...owners.map(({ worker, pin }) =>
            writeConfig(worker, secrets, pin.versionId, pin.specHash),
          ),
        ]);
      },
      catch: configWriteFailed,
    });
    return { configPaths, persistPath, environment };
  },
);
