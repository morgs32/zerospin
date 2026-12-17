import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { makeReleaseSpec } from '@zerospin/core/declaration/makeReleaseSpec';
import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModelVersion } from '@zerospin/core/models/make/makeModelVersion';
import { defineService } from '@zerospin/core/service/defineService';
import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import {
  getAgentNamespaceBindingName,
  getOwnerReleaseBindingName,
  getOwnerReleaseWorkerName,
  SYSTEM_WORKER_STORAGE_LAYOUT,
} from '@zerospin/core/system/ownerReleaseDeployment';
import { makeZerospinError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import {
  ChildProcessSpawner,
  make as makeChildProcessSpawner,
} from 'effect/process/ChildProcessSpawner';
import type * as Scope from 'effect/Scope';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { deployWranglerFn } from '../dist/deploy/deployWranglerFn.js';
import { bootstrapRecord } from '../dist/deploy/utils/bootstrapRecord.js';
import type {
  ICandidateDeployment,
  IDeploymentProject,
  IWorkerDeployment,
} from '../dist/deploy/utils/deploymentTypes.js';
import { loadDeploymentProject } from '../dist/deploy/utils/loadDeploymentProject.js';
import { openRemoteWorkerBinding } from '../dist/deploy/utils/openRemoteWorkerBinding.js';
import { openWranglerDeploymentWorkspace } from '../dist/deploy/utils/openWranglerDeploymentWorkspace.js';
import { planAgentWorkers } from '../dist/deploy/utils/planAgentWorkers.js';
import { prepareAgentWorker } from '../dist/deploy/utils/prepareAgentWorker.js';
import { prepareBootstrapUpload } from '../dist/deploy/utils/prepareBootstrapUpload.js';
import { prepareOwnerReleaseBindings } from '../dist/deploy/utils/prepareOwnerReleaseBindings.js';
import * as candidatePreparation from '../dist/deploy/utils/prepareSystemWorkerCandidate.js';
import * as promotion from '../dist/deploy/utils/promoteSystemWorkerUpdate.js';
import {
  publishWranglerWorkerVersion,
  runWranglerCommand,
} from '../dist/deploy/utils/runWranglerCommand.js';
import * as staging from '../dist/deploy/utils/stageSystemWorkerUpdate.js';
import { systemTrafficRecord } from '../dist/deploy/utils/systemTrafficRecord.js';
import { uploadInitialSystemWorker } from '../dist/deploy/utils/uploadInitialSystemWorker.js';
import { verifyServingSystem } from '../dist/deploy/utils/verifyServingSystem.js';
import { makeWranglerConfig } from '../dist/makeWranglerConfig.js';

const systemApi = vi.hoisted(() => ({
  preflightDeployment: vi.fn(),
  getRepoTableRows: vi.fn(),
  getRepoRegistrations: vi.fn(),
  makeSystemSpec: vi.fn(),
  acceptSystemSpec: vi.fn(),
  getExecutingWorkerVersion: vi.fn(),
  initialize: vi.fn(),
}));
const { preflightDeployment } = systemApi;
vi.mock('@zerospin/core/utils/getApi/getApi', () => ({
  getApi: () => () => Effect.succeed(systemApi),
}));

// Provider recovery scenarios have no authored modules. Compilation is verified in same-release-builds.
vi.mock('../dist/deploy/compileWorker.js', () => ({
  compileWorker: async () => 'export default {}',
}));
vi.mock('../dist/deploy/utils/openRemoteWorkerBinding.js', () => ({
  openRemoteWorkerBinding: vi.fn(),
}));
vi.mock('../dist/deploy/utils/prepareBootstrapUpload.js', () => ({
  prepareBootstrapUpload: vi.fn(),
}));
vi.mock('../dist/deploy/utils/loadDeploymentProject.js', () => ({
  loadDeploymentProject: vi.fn(),
}));
vi.mock('../dist/deploy/utils/runWranglerCommand.js', () => ({
  publishWranglerWorkerVersion: vi.fn(),
  runWranglerCommand: vi.fn(),
}));

let project: IDeploymentProject;

beforeEach(async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'zerospin-deploy-test-'));
  const configModulePath = path.join(cwd, 'zerospin.config.ts');
  const system = makeSystem({ name: 'recovery-test', aggregates: {} });
  const config = makeConfig({ system });
  project = {
    cwd,
    instanceId: 'test',
    wranglerBinPath: path.join(cwd, 'wrangler.js'),
    configModulePath,
    generatedConfig: makeWranglerConfig({
      config,
      configModulePath,
      main: path.join(cwd, 'SystemWorker.js'),
      environment: 'production',
      instanceId: 'test',
    }),
    systemSpec: makeSystemSpec({ system }),
    applicationBindings: undefined,
    aggregateReleaseWorkerMain: '',
    serviceReleaseWorkerMain: '',
    agentReleases: [],
    ownerReleases: [],
    keys: { publishableKey: 'test-publishable', secretKey: 'test-secret' },
    telemetrySecretBindingNames: [],
    telemetrySecrets: {},
  };
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await fs.rm(project.cwd, { recursive: true, force: true });
});

function wranglerJson(value: unknown) {
  return Effect.succeed({
    stdout: JSON.stringify(value),
    records: [],
    workerAbsent: false,
  });
}

function runDeployment<A, E>(
  program: Effect.Effect<A, E, ChildProcessSpawner | Scope.Scope>,
) {
  return Effect.runPromise(
    Effect.scoped(program).pipe(
      Effect.provideService(
        ChildProcessSpawner,
        makeChildProcessSpawner(() =>
          Effect.die(new Error('Unexpected Wrangler subprocess')),
        ),
      ),
    ),
  );
}

it('stages both selected Shopping Agents initially and compiles purchases only when its selection changes', async () => {
  const { system } =
    await import('../../../examples/shopping/src/zerospin/system.ts');
  const second = makeSystemSpec({ system });
  const first = makeSystemSpec({
    system: makeSystem({
      ...system,
      aggregateAgents: {
        user: {
          purchases: {
            releases: { 1: system.aggregateAgents.user.purchases.releases[1] },
            active: 1,
          },
        },
      },
    }),
  });
  const removed = makeSystemSpec({
    system: makeSystem({ ...system, aggregateAgents: {} }),
  });
  const observerOnly = makeSystemSpec({
    system: makeSystem({
      ...system,
      aggregateAgents: {
        user: {
          purchases: {
            releases: system.aggregateAgents.user.purchases.releases,
          },
        },
      },
    }),
  });
  const changed = (previous: typeof first | null, next: typeof first) =>
    planAgentWorkers('abc123', previous, next)
      .filter(plan => plan.changed)
      .map(plan => plan.scriptName);
  const name = 'abc123--shopping--aggregate--user--purchases';
  expect(changed(null, first)).toEqual([
    name,
    'abc123--shopping--service--promotion--reservations',
  ]);
  expect(changed(first, second)).toEqual([name]);
  expect(removed.aggregates.user?.releases).toEqual(
    first.aggregates.user?.releases,
  );
  expect(changed(removed, first)).toEqual([name]);
  expect(observerOnly.aggregateAgents.user?.purchases).toBeUndefined();
  expect(observerOnly.aggregates.user?.agentVersions.purchases).toEqual(
    second.aggregates.user?.agentVersions.purchases,
  );
  expect(changed(second, observerOnly)).toEqual([]);
  expect(planAgentWorkers('abc123', second, observerOnly)).toContainEqual({
    agent: { aggregateName: 'user', agentName: 'purchases' },
    scriptName: name,
    added: false,
    changed: false,
  });
  expect(changed(observerOnly, removed)).toEqual([]);
  expect(changed(second, second)).toEqual([]);
});

it('reopens the saved Agent candidate and recognizes its activation after a lost provider reply', async () => {
  const agent = { aggregateName: 'user', agentName: 'purchases' };
  const scriptName = 'test--recovery-test--aggregate--user--purchases';
  const roots = project.generatedConfig.durable_objects.bindings.map(
    binding => ({
      ...binding,
      type: 'durable_object_namespace',
      namespace_id: 'ns-' + binding.name,
    }),
  );
  const local = ['NodeRepo', 'VersionRepo', 'VersionChain'].map(suffix => {
    const class_name = 'AggregateAgent' + suffix;
    const name = class_name
      .replaceAll(/(?<=[a-z])([A-Z])/g, '_$1')
      .toUpperCase();
    return {
      name,
      class_name,
      namespace_id: 'ns-' + name,
      type: 'durable_object_namespace',
    };
  });
  const stable = [
    ...roots,
    ...local.map(binding => ({
      ...binding,
      script_name: scriptName,
      name: getAgentNamespaceBindingName(binding.name, 'user', 'purchases'),
    })),
  ];
  let versionId = 'previous';
  let message = '';
  let writes = 0;
  vi.mocked(runWranglerCommand).mockImplementation((workspace, args) => {
    expect(path.basename(workspace.configPath)).toBe(scriptName + '.json');
    if (args[0] === 'deployments') {
      return wranglerJson({
        id: versionId + '-deployment',
        created_on: '2026-11-29',
        annotations: { 'workers/message': message },
        versions: [{ version_id: versionId, percentage: 100 }],
      });
    }
    if (args[1] === 'view') {
      return wranglerJson({
        id: args[2],
        resources: {
          bindings: [
            ...local,
            ...roots.map(binding => ({
              ...binding,
              script_name: project.generatedConfig.name,
            })),
          ],
        },
      });
    }
    expect(args.slice(0, 3)).toEqual(['versions', 'deploy', 'candidate@100%']);
    versionId = 'candidate';
    writes++;
    message = 'zerospin-promote-' + workspace.runId;
    return Effect.fail(makeZerospinError('zerospin-wrangler-process-failed'));
  });
  await runDeployment(
    Effect.gen(function* () {
      const workspace = yield* openWranglerDeploymentWorkspace(project);
      const saved = {
        versionId: 'candidate',
        priorDeploymentId: 'previous-deployment',
      };
      for (let retry = 0; retry < 2; retry++) {
        const worker = yield* prepareAgentWorker(workspace, stable, {
          agent,
          scriptName,
          added: false,
        });
        const staged = yield* worker.stage(yield* worker.provision, [], saved);
        expect(
          staged.namespaces.map(binding => binding.namespaceId),
        ).not.toContain(undefined);
        yield* staged.activate;
      }
    }),
  );
  expect(writes).toBe(1);
  expect(publishWranglerWorkerVersion).not.toHaveBeenCalled();
});

it('reuses the tagged serving version on rerun after losing the upload response', async () => {
  const accountId = 'f'.repeat(32);
  const versionId = randomUUID();
  const serving = {
    id: randomUUID(),
    created_on: '2026-11-20T00:00:00Z',
    versions: [{ version_id: versionId, percentage: 100 }],
  };
  const compileBootstrap = vi.mocked(prepareBootstrapUpload);
  compileBootstrap.mockReturnValue(
    Effect.succeed({
      body: new Uint8Array(),
      contentType: 'multipart/form-data',
    }),
  );
  const wrangler = vi.mocked(runWranglerCommand);
  const credentials = wranglerJson({ type: 'api_token', token: 'fake-token' });
  const cloudflare = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', cloudflare);

  const originalRunId = await runDeployment(
    Effect.gen(function* () {
      const workspace = yield* openWranglerDeploymentWorkspace(project);
      const record = bootstrapRecord(workspace, accountId);
      wrangler
        .mockReturnValueOnce(credentials)
        .mockReturnValueOnce(
          Effect.fail(makeZerospinError('zerospin-wrangler-exited')),
        );
      cloudflare
        .mockResolvedValueOnce(
          Response.json(
            { success: false, result: null, errors: [{ code: 10007 }] },
            { status: 404 },
          ),
        )
        .mockResolvedValueOnce(
          Response.json({ success: true, result: [], errors: [] }),
        )
        .mockRejectedValueOnce(new Error('The PUT response was lost'));

      const result = yield* Effect.result(
        uploadInitialSystemWorker(workspace, accountId, record, false),
      );
      expect(result).toMatchObject({
        failure: { code: 'zerospin-bootstrap-upload-pending' },
      });
      expect(yield* record.read).toEqual({
        runId: workspace.runId,
        instanceId: project.instanceId,
      });
      return workspace.runId;
    }),
  );

  await runDeployment(
    Effect.gen(function* () {
      const workspace = yield* openWranglerDeploymentWorkspace(project);
      const record = bootstrapRecord(workspace, accountId);
      const pending = yield* record.read;
      if (!pending) throw new Error('Expected a saved initial upload');
      workspace.runId = pending.runId;
      wrangler
        .mockReturnValueOnce(credentials)
        .mockReturnValueOnce(wranglerJson(serving))
        .mockReturnValueOnce(
          wranglerJson({
            id: versionId,
            annotations: { 'workers/tag': originalRunId },
            resources: { bindings: [] },
          }),
        );
      cloudflare.mockResolvedValueOnce(
        Response.json({
          success: true,
          result: { enabled: false, previews_enabled: false },
          errors: [],
        }),
      );

      expect(
        yield* uploadInitialSystemWorker(workspace, accountId, record, true),
      ).toEqual(serving);
      expect(yield* record.read).toEqual({ ...pending, versionId });
    }),
  );

  expect(compileBootstrap).toHaveBeenCalledTimes(1);
  expect(
    cloudflare.mock.calls.map(([, request]) => request?.method ?? 'GET'),
  ).toEqual(['GET', 'GET', 'PUT', 'GET']);
  expect(wrangler.mock.calls.at(-1)?.[1]).toEqual([
    'versions',
    'view',
    versionId,
    '--json',
  ]);
});

it('refuses promotion when the zero-traffic deployment ID has changed', async () => {
  const candidate: ICandidateDeployment = {
    workerName: project.generatedConfig.name,
    versionId: randomUUID(),
    incumbentVersionId: randomUUID(),
    stagedDeploymentId: randomUUID(),
  };
  const replacedStage: IWorkerDeployment = {
    id: randomUUID(),
    created_on: '2026-11-20T00:00:00Z',
    annotations: { 'workers/message': 'stage-marker' },
    versions: [
      { version_id: candidate.incumbentVersionId, percentage: 100 },
      { version_id: candidate.versionId, percentage: 0 },
    ],
  };
  const wrangler = vi.mocked(runWranglerCommand);
  wrangler.mockReturnValueOnce(wranglerJson(replacedStage));
  const result = await runDeployment(
    Effect.gen(function* () {
      const workspace = yield* openWranglerDeploymentWorkspace(project);
      return yield* Effect.result(
        promotion.promoteSystemWorkerUpdate(
          workspace,
          candidate,
          systemTrafficRecord(workspace, 'f'.repeat(32)),
          {
            specHash: project.systemSpec.hash,
            ownerReleases: [],
            namespaces: [],
            agents: [],
          },
        ),
      );
    }),
  );

  expect(result).toMatchObject({
    failure: { code: 'zerospin-deployment-changed' },
  });
  expect(wrangler.mock.calls.map(([, args]) => args)).toEqual([
    ['deployments', 'status', '--json'],
  ]);
});

it('replaces a zero-traffic candidate with the version built from disk', async () => {
  const incumbentVersionId = randomUUID();
  const versionId = randomUUID();
  const incumbent: IWorkerDeployment = {
    id: randomUUID(),
    created_on: '2026-11-20T00:00:00Z',
    annotations: { 'workers/message': 'zerospin-preflight-' + randomUUID() },
    versions: [
      { version_id: incumbentVersionId, percentage: 100 },
      { version_id: randomUUID(), percentage: 0 },
    ],
  };
  const stagedDeploymentId = randomUUID();
  const versions = [
    { version_id: incumbentVersionId, percentage: 100 },
    { version_id: versionId, percentage: 0 },
  ];
  const publishVersion = vi.mocked(publishWranglerWorkerVersion);
  publishVersion.mockReturnValue(Effect.succeed(versionId));
  const wrangler = vi.mocked(runWranglerCommand);

  await runDeployment(
    Effect.gen(function* () {
      const workspace = yield* openWranglerDeploymentWorkspace(project);
      const record = systemTrafficRecord(workspace, 'f'.repeat(32));
      let observed = incumbent;
      wrangler.mockImplementation((_, args) => {
        if (args[0] === 'deployments') return wranglerJson(observed);
        return Effect.gen(function* () {
          const message = args.at(-1);
          if (!message) throw new Error('Expected a stage annotation');
          expect(message).toMatch(/^zerospin-stage-/);
          expect(args).toEqual([
            'versions',
            'deploy',
            `${incumbentVersionId}@100%`,
            `${versionId}@0%`,
            '--yes',
            '--message',
            message,
          ]);
          expect(yield* record.read.pipe(Effect.orDie)).toEqual({
            phase: 'stage',
            priorDeploymentId: incumbent.id,
            message,
            versions,
          });
          observed = {
            ...incumbent,
            id: stagedDeploymentId,
            annotations: { 'workers/message': message },
            versions: versions.toReversed(),
          };
          return { stdout: '', records: [], workerAbsent: false };
        });
      });

      expect(
        yield* staging.stageSystemWorkerUpdate(workspace, incumbent, record),
      ).toEqual({
        workerName: project.generatedConfig.name,
        versionId,
        incumbentVersionId,
        stagedDeploymentId,
      });
    }),
  );
  expect(publishVersion).toHaveBeenCalledTimes(1);
  expect(wrangler.mock.calls.at(-1)?.[1]).toEqual([
    'deployments',
    'status',
    '--json',
  ]);
});

it.each(['ambiguous', 'incompatible incumbent', 'incompatible staged version'])(
  'stops before retrying a promotion with %s state',
  async state => {
    const accountId = 'f'.repeat(32);
    const candidate = randomUUID();
    const staged: IWorkerDeployment = {
      id: randomUUID(),
      created_on: '2026-11-20T00:00:00Z',
      versions: [
        { version_id: randomUUID(), percentage: 100 },
        { version_id: candidate, percentage: 0 },
      ],
    };
    await runDeployment(
      Effect.gen(function* () {
        const workspace = yield* openWranglerDeploymentWorkspace(project);
        yield* systemTrafficRecord(workspace, accountId).write({
          phase: 'promote',
          priorDeploymentId: staged.id,
          message: 'unconfirmed-promotion',
          ...(state !== 'ambiguous'
            ? {
                preparation: {
                  specHash: project.systemSpec.hash,
                  ownerReleases: [],
                  namespaces: [],
                  agents: [],
                },
              }
            : {}),
          versions: [{ version_id: candidate, percentage: 100 }],
        });
      }),
    );
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', accountId);
    vi.mocked(loadDeploymentProject).mockReturnValue(
      Effect.succeed({ kind: 'project', project }),
    );
    const wrangler = vi.mocked(runWranglerCommand);
    wrangler.mockReturnValueOnce(wranglerJson(staged));
    if (state === 'incompatible staged version') {
      wrangler.mockReturnValueOnce(wranglerJson(staged)).mockReturnValueOnce(
        wranglerJson({
          id: candidate,
          resources: {
            bindings: [
              {
                type: 'plain_text',
                name: 'ZEROSPIN_STORAGE_LAYOUT',
                text: 'foreground-external-attempts-v1',
              },
            ],
          },
        }),
      );
    }
    vi.mocked(openRemoteWorkerBinding).mockReturnValue(
      Effect.succeed('https://binding.example'),
    );
    preflightDeployment.mockReturnValue(
      Effect.succeed({
        versionId: staged.versions[0]!.version_id,
        incumbentSystemSpec: null,
        acceptedOwnerReleases: [],
        ...(state === 'incompatible incumbent'
          ? { supportsForegroundAttemptStorage: true }
          : { storageLayout: SYSTEM_WORKER_STORAGE_LAYOUT }),
        supportsUserBoundActorStorage: true,
        supportsServiceBranchPaging: true,
        supportsAggregateBranchCheckpoints: true,
      }),
    );

    expect(
      await runDeployment(Effect.result(deployWranglerFn())),
    ).toMatchObject({
      failure: {
        code:
          state === 'ambiguous'
            ? 'zerospin-system-traffic-write-pending'
            : state === 'incompatible staged version'
              ? 'system-worker-storage-layout-incompatible'
              : 'zerospin-deployment-preflight-rejected',
        ...(state === 'incompatible staged version' && {
          message: `SystemWorker storage requires ${SYSTEM_WORKER_STORAGE_LAYOUT}. Staged SystemWorker version ${candidate} reported foreground-external-attempts-v1.`,
        }),
      },
    });
    expect(wrangler.mock.calls.map(([, args]) => args)).toEqual([
      ['deployments', 'status', '--json'],
      ...(state === 'incompatible staged version'
        ? [
            ['deployments', 'status', '--json'],
            ['versions', 'view', candidate, '--json'],
          ]
        : []),
    ]);
  },
);

it.each([
  'accepted',
  'provisional',
  'unresolved',
  'stale',
  'mismatch',
  'lost reply',
] as const)(
  'reconciles the %s owner Worker after an interrupted deploy from an older SystemSpec',
  async state => {
    const accountId = 'f'.repeat(32);
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', accountId);
    const release = { serviceName: 'orders', serviceVersion: 1 };
    const definition = defineService({ name: 'orders' });
    const orders = makeServiceRelease(definition, {
      version: 1,
      models: {},
    });
    const system = makeSystem({
      name: 'recovery-test',
      aggregates: {},
      services: { orders: { releases: { 1: orders } } },
    });
    const olderSpec = makeSystemSpec({ system });
    const customer = makeModelVersion(
      defineModel({ name: 'customer', abbreviation: 'cst' }),
      {
        version: 1,
        attributes: { label: primitives.text() },
        indexes: [],
      },
    );
    const updated =
      state === 'accepted'
        ? orders
        : makeServiceRelease(definition, {
            version: 1,
            models: { customer },
          });
    const audit = makeServiceRelease(defineService({ name: 'audit' }), {
      version: 1,
      models: {},
    });
    project.systemSpec = makeSystemSpec({
      system: makeSystem({
        ...system,
        services: {
          ...system.services,
          orders: { releases: { 1: updated } },
          audit: { releases: { 1: audit } },
        },
      }),
    });
    project.ownerReleases = [
      {
        release,
        releaseSpec: makeReleaseSpec(updated),
        source: {
          modulePath: path.join(project.cwd, 'orders.ts'),
          exportName: 'orders',
        },
      },
    ];
    const pin = {
      systemId: 'sys_recovery_test',
      release,
      versionId: randomUUID(),
      specHash: olderSpec.hash,
    };
    const nextVersionId = randomUUID();
    const olderRunId = randomUUID();
    const serving = (versionId: string) => ({
      id: randomUUID(),
      created_on: '2026-11-20T00:00:00Z',
      versions: [{ version_id: versionId, percentage: 100 }],
    });
    let observed = serving(pin.versionId);
    const wrangler = vi.mocked(runWranglerCommand);
    wrangler.mockImplementation((_, args) =>
      args[0] === 'deployments'
        ? wranglerJson(observed)
        : wranglerJson({
            id: pin.versionId,
            annotations: {
              'workers/tag': state === 'unresolved' ? randomUUID() : olderRunId,
            },
            resources: { bindings: [] },
          }),
    );
    vi.mocked(openRemoteWorkerBinding).mockImplementation((_, options) =>
      Effect.succeed('https://owner.example/' + options.ownerRpc),
    );
    let lost = state === 'lost reply';
    const fetchOwner = vi.fn(async (url: string) => {
      if (url.endsWith('getOwnerReleaseIdentity')) return Response.json(pin);
      const fresh = observed.versions[0]?.version_id === nextVersionId;
      if (fresh && lost) {
        lost = false;
        throw new Error('The owner declaration response was lost');
      }
      return Response.json({
        identity: fresh
          ? {
              ...pin,
              versionId: state === 'stale' ? pin.versionId : nextVersionId,
              specHash: project.systemSpec.hash,
            }
          : pin,
        releaseSpec:
          fresh && state !== 'mismatch'
            ? makeReleaseSpec(updated)
            : makeReleaseSpec(orders),
      });
    });
    vi.stubGlobal('fetch', fetchOwner);
    const publish = vi.mocked(publishWranglerWorkerVersion);
    publish.mockImplementation(() =>
      Effect.sync(() => {
        observed = serving(nextVersionId);
        return nextVersionId;
      }),
    );

    const result = await runDeployment(
      Effect.gen(function* () {
        const workspace = yield* openWranglerDeploymentWorkspace(project);
        if (state === 'provisional' || state === 'unresolved') {
          const record = bootstrapRecord(
            workspace,
            accountId,
            getOwnerReleaseWorkerName(project.generatedConfig.name, release),
          );
          yield* record.write({
            runId: olderRunId,
            instanceId: project.instanceId,
            owner: {
              specHash: olderSpec.hash,
              releaseSpec: makeReleaseSpec(orders),
            },
          });
        }
        const result = yield* Effect.result(
          Effect.gen(function* () {
            const owners = yield* prepareOwnerReleaseBindings(
              workspace,
              [
                {
                  type: 'plain_text',
                  name: 'ZEROSPIN_STORAGE_LAYOUT',
                  text: SYSTEM_WORKER_STORAGE_LAYOUT,
                },
                ...['SystemRepo', 'AggregateChain', 'ServiceChain'].map(
                  (class_name, index) => ({
                    type: 'durable_object_namespace',
                    name:
                      ['SYSTEM_REPO', 'AGGREGATE_CHAIN', 'SERVICE_CHAIN'][
                        index
                      ] ?? '',
                    class_name,
                    namespace_id: class_name,
                  }),
                ),
              ],
              pin.systemId,
              state === 'accepted'
                ? new Map([[getOwnerReleaseBindingName(release), pin]])
                : new Map(),
            );
            return yield* owners.publishOwnerReleases();
          }),
        );
        if (state === 'lost reply') {
          const saved = yield* bootstrapRecord(
            workspace,
            accountId,
            getOwnerReleaseWorkerName(project.generatedConfig.name, release),
          ).read;
          expect(saved?.owner).toEqual({
            specHash: project.systemSpec.hash,
            releaseSpec: makeReleaseSpec(updated),
          });
        }
        return result;
      }),
    );

    if (state === 'unresolved') {
      expect(result).toMatchObject({
        failure: { code: 'zerospin-owner-release-upload-pending' },
      });
    } else if (state === 'stale' || state === 'lost reply') {
      expect(result).toMatchObject({
        failure: { code: 'zerospin-owner-release-deployment-unverified' },
      });
    } else if (state === 'mismatch') {
      expect(result).toMatchObject({
        failure: { code: 'zerospin-owner-release-declaration-mismatch' },
      });
    } else {
      expect(result).toMatchObject({
        success: [
          state === 'accepted'
            ? pin
            : {
                ...pin,
                versionId: nextVersionId,
                specHash: project.systemSpec.hash,
              },
        ],
      });
    }
    expect(publish).toHaveBeenCalledTimes(
      state === 'accepted' || state === 'unresolved' ? 0 : 1,
    );
    if (state === 'accepted') {
      expect(fetchOwner.mock.calls.map(([url]) => url)).toEqual([
        'https://owner.example/getOwnerReleaseIdentity',
      ]);
    } else if (state === 'provisional') {
      expect(fetchOwner.mock.calls.map(([url]) => url)).toEqual([
        'https://owner.example/getOwnerReleaseDeclaration',
        'https://owner.example/getOwnerReleaseDeclaration',
      ]);
    }
  },
);

it('recognizes the promoted SystemWorker while owner pin acceptance is pending', async () => {
  const pin = {
    systemId: 'sys_recovery_test',
    release: { serviceName: 'orders', serviceVersion: 1 },
    versionId: randomUUID(),
    specHash: project.systemSpec.hash,
  };
  const versionId = randomUUID();
  const versions = [{ version_id: versionId, percentage: 100 }];
  const intent = {
    phase: 'promote' as const,
    priorDeploymentId: randomUUID(),
    message: 'interrupted-promotion',
    versions,
    preparation: {
      specHash: project.systemSpec.hash,
      ownerReleases: [pin],
      namespaces: [],
      agents: [],
    },
  };
  const deployment = {
    id: randomUUID(),
    created_on: '2026-11-20T00:00:00Z',
    annotations: { 'workers/message': intent.message },
    versions,
  };
  vi.mocked(openRemoteWorkerBinding).mockReturnValue(
    Effect.succeed('https://owner.example'),
  );
  vi.mocked(runWranglerCommand).mockReturnValue(wranglerJson(deployment));
  systemApi.makeSystemSpec.mockReturnValue(Effect.succeed(project.systemSpec));
  systemApi.getRepoTableRows.mockReturnValue(
    Effect.succeed({ rows: [{ spec: JSON.stringify(project.systemSpec) }] }),
  );
  systemApi.getRepoRegistrations
    .mockReturnValueOnce(Effect.succeed([{ repoName: 'retired-aggregate' }]))
    .mockReturnValue(Effect.succeed([]));
  const pagingIncumbent = {
    versionId,
    bootstrap: false,
    supportsServiceBranchPaging: true,
    supportsUserBoundActorStorage: true,
    storageLayout: SYSTEM_WORKER_STORAGE_LAYOUT,
    supportsAggregateBranchPaging: true,
    incumbentSystemSpec: null,
    acceptedOwnerReleases: [],
  };
  preflightDeployment
    .mockReturnValueOnce(
      Effect.succeed({
        versionId,
        bootstrap: false,
        supportsAggregateBranchCheckpoints: true,
        supportsUserBoundActorStorage: true,
        storageLayout: SYSTEM_WORKER_STORAGE_LAYOUT,
        supportsServiceBranchPaging: true,
        incumbentSystemSpec: null,
        acceptedOwnerReleases: [],
      }),
    )
    .mockReturnValueOnce(
      Effect.succeed({
        versionId,
        bootstrap: false,
        supportsAggregateBranchCheckpoints: true,
        supportsUserBoundActorStorage: true,
        storageLayout: SYSTEM_WORKER_STORAGE_LAYOUT,
        supportsServiceBranchPaging: true,
        incumbentSystemSpec: project.systemSpec,
        acceptedOwnerReleases: [pin],
      }),
    )
    .mockReturnValueOnce(
      Effect.succeed({
        versionId,
        bootstrap: false,
        incumbentSystemSpec: project.systemSpec,
        acceptedOwnerReleases: [pin],
      }),
    )
    .mockReturnValueOnce(Effect.succeed(pagingIncumbent))
    .mockReturnValueOnce(Effect.succeed(pagingIncumbent))
    .mockReturnValueOnce(
      Effect.succeed({
        versionId,
        bootstrap: false,
        supportsServiceBranchPaging: true,
        supportsAggregateBranchCheckpoints: true,
        incumbentSystemSpec: null,
        acceptedOwnerReleases: [],
      }),
    );

  await runDeployment(
    Effect.gen(function* () {
      const workspace = yield* openWranglerDeploymentWorkspace(project);
      expect(
        yield* verifyServingSystem(workspace, deployment, intent),
      ).toMatchObject({ versionId, acceptedOwnerReleases: [] });
      expect(
        yield* verifyServingSystem(workspace, deployment, intent),
      ).toMatchObject({ acceptedOwnerReleases: [pin] });
      const refused = yield* verifyServingSystem(
        workspace,
        deployment,
        intent,
      ).pipe(Effect.flip);
      expect(refused.code).toBe('zerospin-deployment-preflight-rejected');
      const aggregateRefusal = yield* verifyServingSystem(
        workspace,
        deployment,
        intent,
      ).pipe(Effect.flip);
      expect(aggregateRefusal.code).toBe(
        'zerospin-deployment-preflight-rejected',
      );
      expect(JSON.stringify(aggregateRefusal.cause)).toContain(
        'aggregate-branch-storage-unverified',
      );
      expect(
        yield* verifyServingSystem(workspace, deployment, intent),
      ).toMatchObject({ versionId, acceptedOwnerReleases: [] });
      const actorRefusal = yield* verifyServingSystem(
        workspace,
        deployment,
        intent,
      ).pipe(Effect.flip);
      expect(actorRefusal.code).toBe('zerospin-deployment-preflight-rejected');
      expect(JSON.stringify(actorRefusal.cause)).toContain(
        'actor-user-projection-storage-unverified',
      );
    }),
  );
});

it.each(['ready', 'stale version', 'wrong owner', 'older serving layout'])(
  'promotes before verifying and completes only for the verified executable (%s)',
  async state => {
    const versionId = randomUUID();
    const previous = {
      id: randomUUID(),
      created_on: '2026-11-22T00:00:00Z',
      versions: [{ version_id: randomUUID(), percentage: 100 }],
    };
    const candidate = {
      workerName: project.generatedConfig.name,
      versionId,
      incumbentVersionId: previous.versions[0]!.version_id,
      stagedDeploymentId: randomUUID(),
    };
    const promoted = {
      ...previous,
      id: randomUUID(),
      versions: [{ version_id: versionId, percentage: 100 }],
    };
    const pin = {
      systemId: 'sys_recovery_test',
      release: { serviceName: 'orders', serviceVersion: 1 },
      versionId: randomUUID(),
      specHash: project.systemSpec.hash,
    };
    const calls: string[] = [];
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'f'.repeat(32));
    vi.mocked(loadDeploymentProject).mockReturnValue(
      Effect.succeed({ kind: 'project', project }),
    );
    vi.mocked(openRemoteWorkerBinding).mockReturnValue(
      Effect.succeed('https://binding.example'),
    );
    vi.mocked(runWranglerCommand).mockImplementation((_, args) =>
      wranglerJson(
        args[0] === 'versions'
          ? {
              id: versionId,
              resources: {
                bindings: [
                  {
                    type: 'service',
                    name: getOwnerReleaseBindingName(pin.release),
                    service: getOwnerReleaseWorkerName(
                      candidate.workerName,
                      pin.release,
                    ),
                  },
                ],
              },
            }
          : calls.includes('promote')
            ? promoted
            : previous,
      ),
    );
    vi.spyOn(
      candidatePreparation,
      'prepareSystemWorkerCandidate',
    ).mockReturnValue(
      Effect.succeed({
        ownerPins: [pin],
        namespaces: [],
        agents: [],
      }),
    );
    vi.spyOn(staging, 'stageSystemWorkerUpdate').mockReturnValue(
      Effect.succeed(candidate),
    );
    vi.spyOn(promotion, 'promoteSystemWorkerUpdate').mockImplementation(() =>
      Effect.sync(() => {
        calls.push('promote');
        return promoted;
      }),
    );
    preflightDeployment.mockImplementation(() =>
      Effect.sync(() => {
        const servingVersion = calls.includes('promote')
          ? state === 'stale version'
            ? candidate.incumbentVersionId
            : versionId
          : candidate.incumbentVersionId;
        if (calls.includes('promote')) calls.push('verify');
        return {
          versionId: servingVersion,
          bootstrap: false,
          supportsAggregateBranchCheckpoints: true,
          supportsUserBoundActorStorage: true,
          ...(state === 'older serving layout' && !calls.includes('promote')
            ? { supportsForegroundAttemptStorage: true }
            : { storageLayout: SYSTEM_WORKER_STORAGE_LAYOUT }),
          supportsServiceBranchPaging: true,
          incumbentSystemSpec: null,
          acceptedOwnerReleases: [],
        };
      }),
    );
    const headers = { 'X-Zerospin-Worker-Version': versionId };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url, options) => {
        if (options.method !== 'POST') return Response.json([pin], { headers });
        const observed =
          state === 'wrong owner' ? { ...pin, versionId: 'wrong-owner' } : pin;
        return Response.json(observed, { headers });
      }),
    );
    systemApi.makeSystemSpec.mockReturnValue(
      Effect.succeed(project.systemSpec),
    );
    systemApi.acceptSystemSpec.mockImplementation(() =>
      Effect.sync(() => {
        calls.push('accept');
      }),
    );
    systemApi.getExecutingWorkerVersion.mockReturnValue(
      Effect.succeed(versionId),
    );
    const initializing = Promise.withResolvers<void>();
    const activated = Promise.withResolvers<void>();
    systemApi.initialize.mockImplementation(() =>
      Effect.promise(async () => {
        calls.push('initialize');
        initializing.resolve();
        await activated.promise;
      }),
    );

    let completed = false;
    const deploying = runDeployment(Effect.result(deployWranglerFn())).then(
      result => {
        completed = true;
        return result;
      },
    );
    if (state === 'ready') {
      await initializing.promise;
      expect(completed).toBe(false);
    }
    activated.resolve();
    const result = await deploying;
    if (state === 'older serving layout') {
      expect(result).toMatchObject({
        failure: { code: 'zerospin-deployment-preflight-rejected' },
      });
      expect(calls).toEqual([]);
      expect(
        candidatePreparation.prepareSystemWorkerCandidate,
      ).not.toHaveBeenCalled();
    } else if (state === 'ready') {
      expect(result._tag).toBe('Success');
      expect(calls).toEqual(['promote', 'verify', 'accept', 'initialize']);
      expect(systemApi.acceptSystemSpec).toHaveBeenCalledWith({
        expectedVersionId: versionId,
      });
      expect(systemApi.initialize).toHaveBeenCalledWith({
        expectedVersionId: versionId,
      });
    } else {
      expect(result).toMatchObject({
        failure: {
          code:
            state === 'stale version'
              ? 'zerospin-deployment-changed'
              : 'zerospin-owner-release-binding-changed',
        },
      });
      expect(calls).toEqual(['promote', 'verify']);
    }
  },
);
