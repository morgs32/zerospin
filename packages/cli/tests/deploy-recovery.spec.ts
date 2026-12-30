import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { it, layer } from '@effect/vitest';
import { makeAggregateAgentRelease } from '@zerospin/core/agent/makeAggregateAgentRelease';
import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeReleaseSpec } from '@zerospin/core/declaration/makeReleaseSpec';
import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { defineService } from '@zerospin/core/service/defineService';
import { makeService } from '@zerospin/core/service/make/makeService';
import { hashSystemSpec } from '@zerospin/core/system/hashSystemSpec';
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
import { Deferred, Effect, Exit, Fiber, Layer } from 'effect';
import {
  ChildProcessSpawner,
  make as makeChildProcessSpawner,
} from 'effect/process/ChildProcessSpawner';
import { afterEach, beforeEach, expect, vi } from 'vitest';

import shopping from '../../../examples/shopping/zerospin.config.ts';
import { profileSpec } from '../../../examples/team-chatroom/tests/selectionFixtures.ts';
import { deployWranglerFn } from '../dist/deploy/deployWranglerFn.js';
import { bootstrapRecord } from '../dist/deploy/utils/bootstrapRecord.js';
import type {
  IDeploymentProject,
  IWorkerDeployment,
} from '../dist/deploy/utils/deploymentTypes.js';
import { loadDeploymentProject } from '../dist/deploy/utils/loadDeploymentProject.js';
import { openRemoteWorkerBinding } from '../dist/deploy/utils/openRemoteWorkerBinding.js';
import { openWranglerDeploymentWorkspace } from '../dist/deploy/utils/openWranglerDeploymentWorkspace.js';
import {
  planAgentWorkers,
  readBoundAgents,
} from '../dist/deploy/utils/planAgentWorkers.js';
import { prepareAgentWorker } from '../dist/deploy/utils/prepareAgentWorker.js';
import { prepareBootstrapUpload } from '../dist/deploy/utils/prepareBootstrapUpload.js';
import { prepareOwnerReleaseBindings } from '../dist/deploy/utils/prepareOwnerReleaseBindings.js';
import { prepareSystemWorkerCandidate } from '../dist/deploy/utils/prepareSystemWorkerCandidate.js';
import { promoteSystemWorkerUpdate } from '../dist/deploy/utils/promoteSystemWorkerUpdate.js';
import type { IWorkerVersionBinding } from '../dist/deploy/utils/readWorkerVersionBindings.js';
import {
  publishWranglerWorkerVersion,
  runWranglerCommand,
} from '../dist/deploy/utils/runWranglerCommand.js';
import {
  systemTrafficRecord,
  type ISystemTrafficIntent,
} from '../dist/deploy/utils/systemTrafficRecord.js';
import { verifyServingSystem } from '../dist/deploy/utils/verifyServingSystem.js';
import {
  aggregateAgentBindings,
  developmentAgentBindings,
  makeWranglerConfig,
  serviceAgentBindings,
} from '../dist/makeWranglerConfig.js';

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

const accountId = 'f'.repeat(32);
const workerName = 'test--recovery-test-zerospin';
const release = { serviceName: 'orders', serviceVersion: 1 };
const renamed = { ...release, serviceName: 'other' };
const upgraded = { ...release, serviceVersion: 2 };
function servingVersion(version_id: string) {
  return {
    ...staged,
    id: version_id + '-deployment',
    versions: [{ version_id, percentage: 100 }],
  };
}

const definition = defineService({ name: 'orders' });
const orders = makeService({ definition, version: 1, models: {} });
const audit = makeService({
  definition: defineService({ name: 'audit' }),
  version: 1,
  models: {},
});
const original = {
  name: 'recovery-test',
  aggregates: {},
  services: { orders: { releases: { 1: orders } } },
};
const olderSpec = makeSystemSpec({ system: makeSystem(original) });
const system = makeSystem({
  ...original,
  services: { ...original.services, audit: { releases: { 1: audit } } },
});
const spec = makeSystemSpec({ system });
const catalog = (...specs: string[]) =>
  Effect.succeed({ rows: specs.map(spec => ({ spec })) });
const pin = {
  systemId: 'sys_recovery_test' as const,
  release,
  versionId: 'owner',
  specHash: olderSpec.hash,
};
const ownerBinding = {
  type: 'service',
  name: getOwnerReleaseBindingName(release),
  service: getOwnerReleaseWorkerName(workerName, release),
};
const layout = {
  type: 'plain_text',
  name: 'ZEROSPIN_STORAGE_LAYOUT',
  text: SYSTEM_WORKER_STORAGE_LAYOUT,
};
const preflight = {
  versionId: 'candidate',
  bootstrap: false,
  systemId: pin.systemId,
  supportsAggregateBranchCheckpoints: true,
  supportsUserBoundActorStorage: true,
  supportsServiceBranchPaging: true,
  storageLayout: SYSTEM_WORKER_STORAGE_LAYOUT,
  incumbentSystemSpec: null,
  acceptedOwnerReleases: [],
};
const preparation = {
  reviewed: {
    systemId: pin.systemId,
    incumbentSpecHash: null,
    acceptedOwnerReleases: [],
  },
  specHash: spec.hash,
  ownerReleases: [pin],
  namespaces: [],
  agents: [],
};
const incumbent = { version_id: 'incumbent', percentage: 100 };
const candidate = { version_id: 'candidate', percentage: 0 };
const staged = {
  id: 'staged',
  created_on: '2026-11-20',
  versions: [incumbent, candidate],
};
const promoteIntent: ISystemTrafficIntent = {
  phase: 'promote',
  priorDeploymentId: staged.id,
  message: 'interrupted-promotion',
  preparation,
  versions: [{ ...candidate, percentage: 100 }],
};
const promoted = {
  ...staged,
  id: 'promoted',
  annotations: { 'workers/message': promoteIntent.message },
  versions: promoteIntent.versions,
};
const request = vi.fn<typeof fetch>();
const wrangler = vi.mocked(runWranglerCommand);
const publish = vi.mocked(publishWranglerWorkerVersion);
const status = ['deployments', 'status', '--json'];
const commands = () => wrangler.mock.calls.map(([, args]) => args);
const { acceptSystemSpec, initialize } = systemApi;
const noProcesses = Layer.succeed(
  ChildProcessSpawner,
  makeChildProcessSpawner(() =>
    Effect.die(new Error('Unexpected Wrangler subprocess')),
  ),
);

function version(id: string, bindings: readonly unknown[] = [], tag?: string) {
  return wranglerJson({
    id,
    resources: { bindings },
    annotations: { 'workers/tag': tag },
  });
}

function attestation(value: unknown, versionId = 'candidate') {
  return Response.json(value, {
    headers: { 'X-Zerospin-Worker-Version': versionId },
  });
}

const trafficRecord = Effect.gen(function* () {
  return systemTrafficRecord(
    yield* openWranglerDeploymentWorkspace(project),
    accountId,
  );
});

let project: IDeploymentProject;

beforeEach(async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'zerospin-deploy-test-'));
  const configModulePath = path.join(cwd, 'zerospin.config.ts');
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
    systemSpec: spec,
    applicationBindings: undefined,
    aggregateReleaseWorkerMain: '',
    serviceReleaseWorkerMain: '',
    agentReleases: [],
    ownerReleases: [],
    keys: { publishableKey: 'test-publishable', secretKey: 'test-secret' },
    telemetrySecretBindingNames: [],
    telemetrySecrets: {},
  };
  vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', accountId);
  vi.stubGlobal('fetch', request);
  vi.mocked(loadDeploymentProject).mockReturnValue(
    Effect.succeed({ kind: 'project', project }),
  );
  vi.mocked(openRemoteWorkerBinding).mockReturnValue(
    Effect.succeed('https://binding.example'),
  );
  preflightDeployment.mockReturnValue(Effect.succeed(preflight));
  systemApi.getRepoTableRows.mockReturnValue(
    catalog(JSON.stringify(olderSpec), JSON.stringify(spec)),
  );
  systemApi.makeSystemSpec.mockReturnValue(Effect.succeed(spec));
});

function namespace(binding: { name: string; class_name: string }) {
  return {
    ...binding,
    type: 'durable_object_namespace',
    namespace_id: 'ns-' + binding.name,
  };
}
function systemNamespaces() {
  return project.generatedConfig.durable_objects.bindings.map(namespace);
}

function servingAgentReply(
  args: readonly string[],
  bindings: readonly unknown[],
) {
  if (args[0] === 'deployments') return wranglerJson(servingVersion('active'));
  return version('active', [
    ...bindings,
    ...systemNamespaces().map(root => ({ ...root, script_name: workerName })),
  ]);
}

afterEach(async () => {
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

const shoppingSpec = makeSystemSpec({ system: shopping.system });

it('places one AgentRepo in each hosted Worker and both classes in development', () => {
  const aggregate = {
    name: 'AGGREGATE_AGENT_REPO',
    class_name: 'AggregateAgentRepo',
  };
  const service = {
    name: 'SERVICE_AGENT_REPO',
    class_name: 'ServiceAgentRepo',
  };
  expect(aggregateAgentBindings).toEqual([aggregate]);
  expect(serviceAgentBindings).toEqual([service]);
  expect(developmentAgentBindings).toEqual([aggregate, service]);
});

it('plans only the reservations Worker for Shopping', () => {
  expect(shoppingSpec.aggregates.user?.agentVersions).toEqual({});
  expect(planAgentWorkers('abc123', null, shoppingSpec)).toEqual([
    {
      agent: { serviceName: 'promotion', agentName: 'reservations' },
      scriptName: 'abc123--shopping--service--promotion--reservations',
      added: true,
      changed: true,
    },
  ]);
});

const task = defineModel({ name: 'task', abbreviation: 'tsk' });
const taskV1 = makeModel({
  definition: task,
  version: 1,
  attributes: { dueAt: primitives.integer() },
  indexes: [],
});
const remind = makeContract({
  definition: defineAggregateContract('remind'),
  version: 1,
  resource: task,
});
const inbox = makeAggregate({
  definition: { name: 'inbox' },
  version: 1,
  models: { task: taskV1 },
  actors: {},
  contracts: { remind },
});
const agent = { aggregateName: 'inbox', agentName: 'reminders' } as const;
const scriptName = 'test--recovery-test--aggregate--inbox--reminders';

function reminderSpec(agentVersion: number | null) {
  const reminders =
    agentVersion === null
      ? null
      : makeAggregateAgentRelease({
          ...agent,
          aggregateVersion: 1,
          agentVersion,
          commandSchedules: {
            remind: {
              contract: remind,
              model: taskV1,
              fields: ['dueAt'],
              dueAt: ({ row }) => row.dueAt,
            },
          },
        });
  return makeSystemSpec({
    system: makeSystem({
      name: 'recovery-test',
      aggregates: {
        inbox: {
          releases: { 1: inbox },
          agents: reminders ? { reminders } : {},
        },
      },
      services: { promotion: shopping.system.services.promotion },
    }),
  });
}

const first = reminderSpec(1);
const next = reminderSpec(2);
const removed = reminderSpec(null);
it.each([
  {
    change: 'initial',
    before: null,
    after: first,
    scripts: [
      scriptName,
      'test--recovery-test--service--promotion--reservations',
    ],
  },
  { change: 'added', before: removed, after: first, scripts: [scriptName] },
  { change: 'upgraded', before: first, after: next, scripts: [scriptName] },
  { change: 'unchanged', before: next, after: next, scripts: [] },
  { change: 'removed', before: next, after: removed, scripts: [] },
])(
  'stages only changed Agent Workers ($change)',
  ({ before, after, scripts }) => {
    const plans = planAgentWorkers('test', before, after);
    expect(
      plans.filter(plan => plan.changed).map(plan => plan.scriptName),
    ).toEqual(scripts);
  },
);

it('keeps the removed Agent Worker reachable for retirement', () => {
  expect(removed.aggregates.inbox?.releases).toEqual(
    next.aggregates.inbox?.releases,
  );
  expect(removed.aggregates.inbox?.agentVersions).toEqual({});
  expect(planAgentWorkers('test', next, removed)).toContainEqual({
    agent,
    scriptName,
    added: false,
    changed: false,
  });
});

layer(noProcesses)('unchanged Agent placement', it => {
  it.effect(
    'recovers only the canonical Aggregate Agent binding for this System',
    () =>
      Effect.gen(function* () {
        const local = namespace(aggregateAgentBindings[0]!);
        const binding = {
          ...local,
          name: getAgentNamespaceBindingName(
            local.name,
            agent.aggregateName,
            agent.agentName,
          ),
          script_name: scriptName,
        };
        const system = { instanceId: 'test', systemName: 'recovery-test' };
        expect(
          yield* readBoundAgents({ ...system, bindings: [binding] }),
        ).toEqual([agent]);
        for (const invalid of [
          {
            ...binding,
            script_name: 'other--recovery-test--aggregate--inbox--reminders',
          },
          {
            ...binding,
            name: getAgentNamespaceBindingName(local.name, 'inbox', 'other'),
          },
        ]) {
          const failure = yield* Effect.exit(
            readBoundAgents({ ...system, bindings: [invalid] }),
          );
          expect(Exit.findErrorOption(failure)).toMatchObject({
            value: { code: 'zerospin-agent-worker-namespace-unverified' },
          });
        }
      }),
  );

  const script = 'test--recovery-test--service--promotion--reservations';
  const repo = namespace(serviceAgentBindings[0]!);
  const stable = {
    ...repo,
    name: getAgentNamespaceBindingName(repo.name, 'promotion', 'reservations'),
    script_name: script,
  };
  const pinned = {
    serviceName: 'promotion',
    serviceVersion:
      removed.serviceAgents.promotion!.reservations!.serviceVersion,
  };

  it.effect.each([
    { scenario: 'retains the matching namespace and owner', code: null },
    {
      scenario:
        'keeps an omitted Agent reachable from a fresh workspace after interrupted removal',
      code: null,
      omitted: true,
    },
    {
      scenario:
        'rejects a moved namespace even when both selections omit the Agent',
      omitted: true,
      namespaceId: 'other',
      code: 'zerospin-agent-worker-namespace-changed',
    },
    {
      scenario: 'rejects a moved local namespace',
      namespaceId: 'other',
      code: 'zerospin-agent-worker-namespace-changed',
    },
    {
      scenario: 'rejects a different serving owner',
      service: 'other',
      code: 'zerospin-owner-release-binding-changed',
    },
  ])('$scenario', row =>
    Effect.gen(function* () {
      const declaration = row.omitted ? spec : removed;
      project.systemSpec = declaration;
      const workspace = yield* openWranglerDeploymentWorkspace(project);
      const roots = systemNamespaces();
      wrangler.mockImplementation((worker, args) => {
        if (worker.configPath === workspace.configPath) {
          return version('candidate', [layout, stable, ...roots]);
        }
        expect(path.basename(worker.configPath)).toBe(script + '.json');
        return servingAgentReply(args, [
          { ...repo, namespace_id: row.namespaceId ?? repo.namespace_id },
          {
            type: 'service',
            name: getOwnerReleaseBindingName(pinned),
            service:
              row.service ?? getOwnerReleaseWorkerName(workerName, pinned),
          },
        ]);
      });
      request.mockResolvedValueOnce(attestation([]));
      const prepare = prepareSystemWorkerCandidate({
        workspace,
        serving: {
          versionId: 'candidate',
          systemId: 'sys_recovery_test',
          bootstrap: false,
          acceptedOwnerReleases: [],
          deployment: promoted,
          url: 'https://binding.example',
          incumbentSystemSpec: declaration,
        },
      });
      if (row.code) {
        const failure = yield* Effect.exit(prepare);
        expect(Exit.findErrorOption(failure)).toMatchObject({
          value: { code: row.code },
        });
      } else {
        const result = yield* prepare;
        expect(result.agents).toEqual([]);
        const config = yield* Effect.promise(() =>
          fs.readFile(workspace.configPath, 'utf8'),
        );
        expect(JSON.parse(config).durable_objects.bindings).toContainEqual({
          name: stable.name,
          class_name: stable.class_name,
          script_name: script,
        });
        expect(result.namespaces).toContainEqual({
          name: stable.name,
          class_name: stable.class_name,
          script_name: script,
          namespaceId: repo.namespace_id,
        });
      }
      expect(commands()).toEqual([
        ['versions', 'view', 'candidate', '--json'],
        status,
        ['versions', 'view', 'active', '--json'],
      ]);
      expect(publish).not.toHaveBeenCalled();
    }),
  );

  // 1. Interrupt promotion. 2. Change one binding. 3. Repair it and resume.
  it.effect.each([
    {
      scenario: 'the retained owner before replaying a traffic write',
      moved: false,
      code: 'zerospin-owner-release-binding-changed',
    },
    {
      scenario: 'the retained owner after traffic moved',
      moved: true,
      code: 'zerospin-owner-release-binding-changed',
    },
    {
      scenario: 'the local namespace of an omitted but still bound Agent',
      moved: true,
      omitted: true,
      code: 'zerospin-agent-worker-namespace-changed',
    },
  ])('rechecks $scenario on retry', ({ moved, omitted, code }) =>
    Effect.gen(function* () {
      const declaration = omitted ? spec : removed;
      project.systemSpec = declaration;
      const traffic = yield* trafficRecord;
      const roots = systemNamespaces();
      const owner = {
        type: 'service',
        name: getOwnerReleaseBindingName(pinned),
        service: getOwnerReleaseWorkerName(workerName, pinned),
      };
      const identity = { ...pin, release: pinned, specHash: removed.hash };
      let current: IWorkerDeployment = servingVersion('incumbent');
      let agentOwner = owner;
      let local = repo;
      let interrupt = true;
      preflightDeployment.mockImplementation(() =>
        Effect.succeed({
          ...preflight,
          versionId: current.versions[0]!.version_id,
          incumbentSystemSpec: declaration,
          acceptedOwnerReleases: [identity],
        }),
      );
      systemApi.makeSystemSpec.mockReturnValue(Effect.succeed(declaration));
      acceptSystemSpec.mockReturnValue(Effect.void);
      initialize.mockReturnValue(Effect.void);
      systemApi.getExecutingWorkerVersion.mockReturnValue(
        Effect.succeed('candidate'),
      );
      request
        .mockResolvedValueOnce(attestation([identity], 'incumbent'))
        .mockResolvedValueOnce(attestation(identity, 'incumbent'))
        .mockResolvedValueOnce(attestation([identity]))
        .mockResolvedValueOnce(attestation(identity));
      publish.mockReturnValue(Effect.succeed('candidate'));
      wrangler.mockImplementation((worker, args) => {
        if (path.basename(worker.configPath) === script + '.json') {
          return servingAgentReply(args, [local, agentOwner]);
        }
        if (args[0] === 'deployments') return wranglerJson(current);
        if (args[1] === 'view') {
          return version(args[2]!, [layout, owner, stable, ...roots]);
        }
        const annotations = { 'workers/message': args.at(-1)! };
        if (args.includes('candidate@0%')) {
          current = { ...staged, annotations };
          return wranglerJson({});
        }
        if (!interrupt || moved) current = { ...promoted, annotations };
        if (!interrupt) return wranglerJson({});
        return Effect.fail(
          makeZerospinError('zerospin-wrangler-process-failed'),
        );
      });

      // 1 — Lose the promotion reply with the candidate at 0% or 100%.
      const interrupted = yield* Effect.exit(deployWranglerFn());
      expect(Exit.findErrorOption(interrupted)).toMatchObject({
        value: { code: 'zerospin-wrangler-process-failed' },
      });
      const saved = yield* traffic.read;
      expect(saved?.phase).toBe('promote');

      // 2 — Only the serving AgentWorker changes. Refuse before any writes.
      interrupt = false;
      if (omitted) local = { ...repo, namespace_id: 'other' };
      else agentOwner = { ...owner, service: 'other' };
      wrangler.mockClear();
      publish.mockClear();
      const retry = yield* Effect.exit(deployWranglerFn());
      expect(Exit.findErrorOption(retry)).toMatchObject({ value: { code } });
      expect(commands().some(args => args.includes('deploy'))).toBe(false);
      expect(publish).not.toHaveBeenCalled();
      expect(acceptSystemSpec).not.toHaveBeenCalled();
      expect(initialize).not.toHaveBeenCalled();
      expect(yield* traffic.read).toEqual(saved);

      // 3 — Restore the binding and finish the saved promotion.
      agentOwner = owner;
      local = repo;
      expect(yield* deployWranglerFn()).toMatchObject({
        data: { versionId: 'candidate' },
      });
      expect(yield* traffic.read).toBeUndefined();
      expect(publish).not.toHaveBeenCalled();
    }),
  );
});

layer(noProcesses)('saved Agent activation', it => {
  // 1. Lose the activation reply. 2. Reopen against the same serving namespaces.
  it.effect.each([
    { scenario: 'recovers a lost activation reply', wrongOwner: false },
    {
      scenario: 'rejects a moved prior owner on upgrade',
      wrongOwner: false,
      wrongPrior: true,
    },
    {
      scenario: 'rejects a staged Agent bound to the wrong owner',
      wrongOwner: true,
    },
  ])('$scenario', ({ wrongOwner, wrongPrior }) =>
    Effect.gen(function* () {
      project.systemSpec = next;
      const roots = systemNamespaces();
      const local = aggregateAgentBindings.map(namespace);
      const pinned = { aggregateName: 'inbox', aggregateVersion: 1 };
      const owner = {
        type: 'service',
        name: getOwnerReleaseBindingName(pinned),
        service:
          wrongOwner || wrongPrior
            ? 'other'
            : getOwnerReleaseWorkerName(workerName, pinned),
      };
      const stable = [
        ...roots,
        ...local.map(binding => ({
          ...binding,
          script_name: scriptName,
          name: getAgentNamespaceBindingName(
            binding.name,
            agent.aggregateName,
            agent.agentName,
          ),
        })),
      ];
      const remote = roots.map(binding => ({
        ...binding,
        script_name: workerName,
      }));
      let current: IWorkerDeployment = servingVersion('incumbent');
      const saved = { versionId: 'candidate', priorDeploymentId: current.id };
      const workspace = yield* openWranglerDeploymentWorkspace(project);
      const message = 'zerospin-promote-' + workspace.runId;
      // 1. Cloudflare moves traffic before the caller loses the reply.
      wrangler.mockImplementation((agentWorkspace, args) => {
        expect(path.basename(agentWorkspace.configPath)).toBe(
          scriptName + '.json',
        );
        if (args[0] === 'deployments') return wranglerJson(current);
        if (args[1] === 'view') {
          return version(args[2]!, [...local, ...remote, owner]);
        }
        current = { ...promoted, annotations: { 'workers/message': message } };
        return Effect.fail(
          makeZerospinError('zerospin-wrangler-process-failed'),
        );
      });
      if (wrongPrior) {
        const failure = yield* Effect.exit(
          prepareAgentWorker({
            workspace,
            servingBindings: stable,
            plan: { agent, scriptName, added: false },
            priorOwner: pinned,
          }),
        );
        expect(Exit.findErrorOption(failure)).toMatchObject({
          value: { code: 'zerospin-owner-release-binding-changed' },
        });
        expect(commands()).toEqual([
          status,
          ['versions', 'view', 'incumbent', '--json'],
        ]);
        expect(publish).not.toHaveBeenCalled();
        return;
      }
      // 2. Reopening must not write traffic again.
      for (let attempt = 0; attempt < 2; attempt++) {
        const worker = yield* prepareAgentWorker({
          workspace,
          servingBindings: stable,
          plan: { agent, scriptName, added: false },
        });
        const stage = worker.stage({
          incumbent: yield* worker.provision,
          services: [],
          recovery: saved,
        });
        if (wrongOwner) {
          const failure = yield* Effect.exit(stage);
          expect(Exit.findErrorOption(failure)).toMatchObject({
            value: { code: 'zerospin-owner-release-binding-changed' },
          });
          expect(commands().some(args => args[1] === 'deploy')).toBe(false);
          return;
        }
        const stagedAgent = yield* stage;
        expect(stagedAgent.namespaces.map(n => n.namespaceId)).toEqual(
          local.map(b => b.namespace_id),
        );
        yield* stagedAgent.activate;
      }
      const writes = commands().filter(args => args[1] === 'deploy');
      expect(writes).toEqual([
        ['versions', 'deploy', 'candidate@100%', '--yes', '--message', message],
      ]);
      expect(publish).not.toHaveBeenCalled();
    }),
  );
});

layer(noProcesses)('initial SystemWorker upload', it => {
  // 1. Lose the PUT response. 2. Reconcile only the run that issued it.
  it.effect.each([
    { tag: 'foreign', matches: false },
    { tag: 'saved', matches: true },
  ])('checks the $tag run tag on rerun', ({ matches }) =>
    Effect.gen(function* () {
      const record = bootstrapRecord(
        yield* openWranglerDeploymentWorkspace(project),
        accountId,
      );
      const versionId = randomUUID();
      const credentials = wranglerJson({
        type: 'api_token',
        token: 'fake-token',
      });
      const serving = wranglerJson(servingVersion(versionId));
      const body = new Uint8Array([1, 2, 3]);
      vi.mocked(prepareBootstrapUpload).mockReturnValue(
        Effect.succeed({ body, contentType: 'multipart/form-data' }),
      );
      wrangler
        .mockReturnValueOnce(
          Effect.succeed({ stdout: 'null', records: [], workerAbsent: true }),
        )
        .mockReturnValueOnce(credentials)
        .mockReturnValueOnce(
          Effect.fail(makeZerospinError('zerospin-wrangler-exited')),
        );
      request
        .mockResolvedValueOnce(
          Response.json(
            { success: false, result: null, errors: [{ code: 10007 }] },
            { status: 404 },
          ),
        )
        .mockResolvedValueOnce(Response.json({ success: true, result: [] }))
        .mockRejectedValueOnce(new Error('lost PUT reply'));

      // 1. Only the local record can identify the upload now.
      const lost = yield* Effect.exit(deployWranglerFn());
      const code = 'zerospin-bootstrap-upload-pending';
      expect(Exit.findErrorOption(lost)).toMatchObject({ value: { code } });
      const pending = yield* record.read;
      const runId = vi.mocked(prepareBootstrapUpload).mock.calls[0]![0].runId;
      expect(pending).toEqual({ runId, instanceId: 'test' });
      expect(request.mock.calls[2]?.[1]?.body).toEqual(body);

      // 2. The correct tag reaches the next guard, which refuses a non-bootstrap runtime.
      const tag = matches ? runId : randomUUID();
      wrangler
        .mockReturnValueOnce(serving)
        .mockReturnValueOnce(credentials)
        .mockReturnValueOnce(serving)
        .mockReturnValueOnce(version(versionId, [], tag))
        .mockReturnValue(serving);
      preflightDeployment.mockReturnValue(
        Effect.succeed({ ...preflight, versionId }),
      );
      request.mockResolvedValueOnce(
        Response.json({
          success: true,
          result: { enabled: false, previews_enabled: false },
        }),
      );
      const retry = yield* Effect.exit(deployWranglerFn());
      const expected = matches ? 'zerospin-bootstrap-version-mismatch' : code;
      expect(Exit.findErrorOption(retry)).toMatchObject({
        value: { code: expected },
      });
      expect(yield* record.read).toEqual(
        matches ? { ...pending, versionId } : pending,
      );
      expect(prepareBootstrapUpload).toHaveBeenCalledTimes(1);
      const methods = request.mock.calls.map(
        ([, init]) => init?.method ?? 'GET',
      );
      expect(methods).toEqual(
        matches ? ['GET', 'GET', 'PUT', 'GET'] : ['GET', 'GET', 'PUT'],
      );
      expect(commands()).toContainEqual([
        'versions',
        'view',
        versionId,
        '--json',
      ]);
    }),
  );
});

layer(noProcesses)('promoteSystemWorkerUpdate', it => {
  const selected = {
    workerName,
    versionId: 'candidate',
    incumbentVersionId: 'incumbent',
    stagedDeploymentId: staged.id,
  };
  const other = { ...candidate, version_id: 'other' };
  it.effect.each([
    ['deployment ID', 'replaced', staged.versions],
    ['version count', staged.id, [incumbent, candidate, other]],
    [
      'incumbent version',
      staged.id,
      [{ ...other, percentage: 100 }, candidate],
    ],
    ['candidate version', staged.id, [incumbent, other]],
    [
      'incumbent traffic',
      staged.id,
      [{ ...incumbent, percentage: 99 }, candidate],
    ],
    [
      'candidate traffic',
      staged.id,
      [incumbent, { ...candidate, percentage: 1 }],
    ],
  ] as const)('refuses promotion after a change in %s', ([, id, versions]) =>
    Effect.gen(function* () {
      const workspace = yield* openWranglerDeploymentWorkspace(project);
      const record = systemTrafficRecord(workspace, accountId);
      wrangler.mockReturnValueOnce(wranglerJson({ ...staged, id, versions }));
      const failure = yield* Effect.exit(
        promoteSystemWorkerUpdate({
          workspace,
          candidate: selected,
          record,
          preparation,
        }),
      );
      expect(Exit.findErrorOption(failure)).toMatchObject({
        value: { code: 'zerospin-deployment-changed' },
      });
      expect(commands()).toEqual([status]);
      expect(yield* record.read).toBeUndefined();
    }),
  );
});

layer(noProcesses)('interrupted promotion', it => {
  it.effect(
    'recreates the intended first-deploy ingress when resuming a promoted version',
    () =>
      Effect.gen(function* () {
        const workspace = yield* openWranglerDeploymentWorkspace(project);
        const config = yield* Effect.promise(() =>
          fs.readFile(workspace.configPath, 'utf8'),
        );
        // A resumed promotion skips candidate preparation before triggers deploy.
        expect(JSON.parse(config)).toMatchObject({
          workers_dev: true,
          preview_urls: false,
        });
      }),
  );

  const { preparation: _preparation, ...withoutPreparation } = promoteIntent;
  const pending = 'zerospin-system-traffic-write-pending';
  const oldLayout = 'actor-execution-access-v1';
  const incumbentView = ['versions', 'view', 'incumbent', '--json'];
  const view = ['versions', 'view', 'candidate', '--json'];
  const previous = { ...preparation, specHash: olderSpec.hash };
  const changed = { ...promoteIntent, preparation: previous };
  const other = { ...candidate, version_id: 'other' };
  const split = { ...candidate, percentage: 1 };
  const namespace = {
    name: getAgentNamespaceBindingName(
      'AGGREGATE_AGENT_REPO',
      'inbox',
      'reminders',
    ),
    class_name: 'AggregateAgentRepo',
    script_name: scriptName,
    namespaceId: 'reviewed',
  };
  const local = {
    type: 'durable_object_namespace',
    name: 'AGGREGATE_AGENT_REPO',
    class_name: namespace.class_name,
    namespace_id: namespace.namespaceId,
  };
  const stable = {
    ...local,
    name: namespace.name,
    script_name: namespace.script_name,
  };

  function mockRetainedReminders(
    deployment: IWorkerDeployment,
    candidateBindings: readonly unknown[],
  ) {
    const roots = systemNamespaces();
    wrangler.mockImplementation((worker, args) => {
      if (path.basename(worker.configPath) === scriptName + '.json') {
        return servingAgentReply(args, [local]);
      }
      if (args[0] === 'deployments') return wranglerJson(deployment);
      return args[2] === 'incumbent'
        ? version('incumbent', [layout, ownerBinding, stable, ...roots])
        : version('candidate', [layout, ...candidateBindings, ...roots]);
    });
  }

  // 1. Resume promotion. 2. Pause retirement. 3. Lose its reply. 4. Retry in place.
  it.effect(
    'retains the removed namespace until retirement is acknowledged on retry',
    () =>
      Effect.gen(function* () {
        // 1 — The promoted Worker still binds the removed AgentRepo.
        const traffic = yield* trafficRecord;
        const saved = {
          ...promoteIntent,
          preparation: { ...preparation, namespaces: [namespace] },
        };
        yield* traffic.write(saved);
        mockRetainedReminders(promoted, [ownerBinding, stable]);
        for (let attempt = 0; attempt < 2; attempt++) {
          request
            .mockResolvedValueOnce(attestation([pin]))
            .mockResolvedValueOnce(attestation(pin));
        }
        acceptSystemSpec.mockReturnValue(Effect.void);
        systemApi.getExecutingWorkerVersion.mockReturnValue(
          Effect.succeed('candidate'),
        );
        const retiring = yield* Deferred.make<void>();
        const committed = yield* Deferred.make<void>();
        initialize
          .mockReturnValueOnce(
            Deferred.succeed(retiring, undefined).pipe(
              Effect.andThen(Deferred.await(committed)),
              Effect.andThen(
                Effect.fail(
                  makeZerospinError({
                    code: 'agent-initialization-failed',
                    message: 'Lost retirement reply',
                  }),
                ),
              ),
            ),
          )
          .mockReturnValueOnce(Effect.void);
        // 2 — Keep the promotion pending until initialization finishes.
        const deployment = yield* Effect.forkChild(deployWranglerFn());
        yield* Deferred.await(retiring);
        expect(deployment.pollUnsafe()).toBeUndefined();
        expect(yield* traffic.read).toEqual(saved);
        // 3 — A lost reply leaves the original namespace in the recovery record.
        yield* Deferred.succeed(committed, undefined);
        const failure = yield* Fiber.await(deployment);
        expect(Exit.findErrorOption(failure)).toMatchObject({
          value: {
            code: 'zerospin-deployment-readiness-failed',
            cause: expect.stringContaining('Lost retirement reply'),
          },
        });
        expect(yield* traffic.read).toEqual(saved);
        // 4 — Recover using that same promotion.
        preflightDeployment.mockReturnValue(
          Effect.succeed({
            ...preflight,
            incumbentSystemSpec: spec,
            acceptedOwnerReleases: [pin],
          }),
        );
        expect(yield* deployWranglerFn()).toMatchObject({
          data: { versionId: 'candidate' },
        });
        expect(acceptSystemSpec).toHaveBeenLastCalledWith({
          expectedVersionId: 'candidate',
          reviewed: {
            systemId: pin.systemId,
            incumbentSpecHash: spec.hash,
            acceptedOwnerReleases: [pin],
          },
        });
        expect(initialize.mock.calls).toEqual([
          [{ expectedVersionId: 'candidate' }],
          [{ expectedVersionId: 'candidate' }],
        ]);
        expect(yield* traffic.read).toBeUndefined();
        expect(publish).not.toHaveBeenCalled();
        expect(commands().some(args => args.includes('deploy'))).toBe(false);
      }),
  );

  it.effect.each([
    ['the candidate is still staged', staged, 'incumbent', [pin]],
    ['a pin is missing', promoted, 'candidate', []],
    ['a pin changed', promoted, 'candidate', [{ ...pin, versionId: 'other' }]],
    [
      'an unrelated pin appeared',
      promoted,
      'candidate',
      [pin, { ...pin, release: renamed }],
    ],
  ] as const)(
    'rejects apparent acceptance when %s',
    ([, deployment, versionId, acceptedOwnerReleases]) =>
      Effect.gen(function* () {
        const traffic = yield* trafficRecord;
        yield* traffic.write(promoteIntent);
        wrangler.mockReturnValue(wranglerJson(deployment));
        preflightDeployment.mockReturnValue(
          Effect.succeed({
            ...preflight,
            versionId,
            incumbentSystemSpec: spec,
            acceptedOwnerReleases,
          }),
        );
        const retry = yield* Effect.exit(deployWranglerFn());
        expect(Exit.findErrorOption(retry)).toMatchObject({
          value: { code: 'zerospin-deployment-changed' },
        });
        expect(commands()).toEqual([status, status]);
        expect(yield* traffic.read).toEqual(promoteIntent);
        expect(acceptSystemSpec).not.toHaveBeenCalled();
        expect(initialize).not.toHaveBeenCalled();
      }),
  );

  it.effect.each([
    {
      fault: 'renamed Agent class',
      binding: { class_name: 'AggregateAgentNodeRepo' },
      code: 'zerospin-agent-worker-namespace-unverified',
    },
    {
      fault: 'replaced Agent namespace',
      binding: { namespace_id: 'different' },
      code: 'zerospin-agent-worker-namespace-changed',
    },
    {
      fault: 'changed owner binding',
      binding: {},
      owner: { service: 'other' },
      code: 'zerospin-owner-release-binding-changed',
    },
  ])(
    'refuses a $fault before replaying the traffic write',
    ({ binding, owner, code }) =>
      Effect.gen(function* () {
        const traffic = yield* trafficRecord;
        const saved = {
          ...promoteIntent,
          preparation: { ...preparation, namespaces: [namespace] },
        };
        yield* traffic.write(saved);
        preflightDeployment.mockReturnValue(
          Effect.succeed({ ...preflight, versionId: 'incumbent' }),
        );
        mockRetainedReminders(staged, [
          { ...ownerBinding, ...owner },
          { ...stable, ...binding },
        ]);
        const failure = yield* Effect.exit(deployWranglerFn());
        expect(Exit.findErrorOption(failure)).toMatchObject({
          value: { code },
        });
        expect(commands()).toEqual([
          status,
          status,
          incumbentView,
          status,
          ['versions', 'view', 'active', '--json'],
          view,
        ]);
        expect(yield* traffic.read).toEqual(saved);
        expect(acceptSystemSpec).not.toHaveBeenCalled();
      }),
  );
  it.effect.each([
    { field: 'missing preparation', intent: withoutPreparation, code: pending },
    { field: 'changed declaration', intent: changed, code: pending },
    { field: 'changed stage', id: 'replaced', code: pending },
    { field: 'changed candidate', versions: [incumbent, other], code: pending },
    { field: 'split traffic', versions: [incumbent, split], code: pending },
    {
      field: 'incompatible incumbent',
      storageLayout: oldLayout,
      code: 'zerospin-deployment-preflight-rejected',
    },
    {
      field: 'wrong Wrangler version',
      versionId: 'other',
      code: 'zerospin-wrangler-version-bindings-invalid',
      reads: [status, status, incumbentView, view],
    },
    {
      field: 'incompatible staged layout',
      code: 'system-worker-storage-layout-incompatible',
      reads: [status, status, incumbentView, view],
      message: `SystemWorker storage requires ${SYSTEM_WORKER_STORAGE_LAYOUT}. Staged SystemWorker version candidate reported ${oldLayout}.`,
    },
  ])('stops before retry for $field', row =>
    Effect.gen(function* () {
      const traffic = yield* trafficRecord;
      const saved = row.intent ?? promoteIntent;
      yield* traffic.write(saved);
      preflightDeployment.mockReturnValue(
        Effect.succeed({
          ...preflight,
          versionId: 'incumbent',
          storageLayout: row.storageLayout ?? SYSTEM_WORKER_STORAGE_LAYOUT,
        }),
      );
      wrangler.mockImplementation((_, args) =>
        args[0] === 'deployments'
          ? wranglerJson({
              ...staged,
              id: row.id ?? staged.id,
              versions: row.versions ?? staged.versions,
            })
          : args[2] === 'incumbent'
            ? version('incumbent', [layout])
            : version(row.versionId ?? 'candidate', [
                { ...layout, text: oldLayout },
              ]),
      );

      const failure = yield* Effect.exit(deployWranglerFn());
      const value = row.message
        ? { code: row.code, message: row.message }
        : { code: row.code };
      expect(Exit.findErrorOption(failure)).toMatchObject({ value });
      expect(commands()).toEqual(row.reads ?? [status]);
      expect(yield* traffic.read).toEqual(saved);
      expect(acceptSystemSpec).not.toHaveBeenCalled();
    }),
  );
});

layer(noProcesses)('owner release recovery', it => {
  const customer = makeModel({
    definition: defineModel({ name: 'customer', abbreviation: 'cst' }),
    version: 1,
    attributes: { label: primitives.text() },
    indexes: [],
  });
  const updated = makeService({ definition, version: 1, models: { customer } });
  const releaseSpec = makeReleaseSpec(updated);
  const updatedSpec = makeSystemSpec({
    system: makeSystem({
      ...original,
      services: { orders: { releases: { 1: updated } } },
    }),
  });
  const next = { ...pin, versionId: 'updated', specHash: updatedSpec.hash };
  const pending = {
    runId: randomUUID(),
    instanceId: 'test',
    owner: { specHash: pin.specHash, releaseSpec: makeReleaseSpec(orders) },
  };
  const declarationUrl = 'https://owner.example/getOwnerReleaseDeclaration';
  const prior = servingVersion(pin.versionId);
  const previousSpec = pending.owner.releaseSpec;
  const accepted = new Map([[ownerBinding.name, pin]]);
  const ownerWorkspace = Effect.gen(function* () {
    const workspace = yield* openWranglerDeploymentWorkspace(project);
    const record = bootstrapRecord(workspace, accountId, ownerBinding.service);
    const inputs = [
      workspace,
      [layout, ...systemNamespaces()],
      pin.systemId,
    ] as const;
    return { inputs, record, runId: workspace.runId };
  });
  beforeEach(() => {
    project.systemSpec = updatedSpec;
    project.ownerReleases = [
      {
        release,
        releaseSpec,
        source: { modulePath: 'orders.ts', exportName: 'orders' },
      },
    ];
    vi.mocked(openRemoteWorkerBinding).mockImplementation((_, options) =>
      Effect.succeed('https://owner.example/' + options.ownerRpc),
    );
    wrangler.mockReturnValue(wranglerJson(prior));
    publish.mockImplementation(() => {
      wrangler.mockReturnValue(wranglerJson(servingVersion(next.versionId)));
      return Effect.succeed(next.versionId);
    });
  });

  it.effect('reuses the older accepted executable without publishing', () =>
    Effect.gen(function* () {
      project.systemSpec = spec;
      const [loaded] = project.ownerReleases;
      project.ownerReleases = [{ ...loaded!, releaseSpec: previousSpec }];
      const { inputs } = yield* ownerWorkspace;
      request.mockResolvedValueOnce(Response.json(pin));
      const owners = yield* prepareOwnerReleaseBindings(...inputs, accepted);
      expect(yield* owners.publishOwnerReleases()).toEqual([pin]);
      expect(request.mock.calls.map(([url]) => url)).toEqual([
        'https://owner.example/getOwnerReleaseIdentity',
      ]);
      expect(publish).not.toHaveBeenCalled();
    }),
  );

  it.effect(
    'verifies the provisional declaration before publishing the updated one',
    () =>
      Effect.gen(function* () {
        const { inputs, record } = yield* ownerWorkspace;
        yield* record.write(pending);
        wrangler
          .mockReturnValueOnce(wranglerJson(prior))
          .mockReturnValueOnce(version(pin.versionId, [], pending.runId));
        request
          .mockResolvedValueOnce(
            Response.json({ identity: pin, releaseSpec: previousSpec }),
          )
          .mockResolvedValueOnce(
            Response.json({ identity: next, releaseSpec }),
          );
        const owners = yield* prepareOwnerReleaseBindings(...inputs, new Map());
        expect(yield* owners.publishOwnerReleases()).toEqual([next]);
        expect(publish).toHaveBeenCalledTimes(1);
        expect(request.mock.calls.map(([url]) => url)).toEqual([
          declarationUrl,
          declarationUrl,
        ]);
        expect(yield* record.read).toBeUndefined();
      }),
  );

  it.effect('keeps the provisional upload when another run is serving', () =>
    Effect.gen(function* () {
      const { inputs, record } = yield* ownerWorkspace;
      yield* record.write(pending);
      wrangler
        .mockReturnValueOnce(wranglerJson(prior))
        .mockReturnValueOnce(version(pin.versionId, [], randomUUID()));
      const failure = yield* Effect.exit(
        prepareOwnerReleaseBindings(...inputs, new Map()),
      );
      expect(Exit.findErrorOption(failure)).toMatchObject({
        value: { code: 'zerospin-owner-release-upload-pending' },
      });
      expect(yield* record.read).toEqual(pending);
      expect(request).not.toHaveBeenCalled();
      expect(publish).not.toHaveBeenCalled();
    }),
  );

  it.effect.each([
    { field: 'System', change: { systemId: 'other' } },
    { field: 'release name', change: { release: renamed } },
    { field: 'release version', change: { release: upgraded } },
    { field: 'stale executable', change: { versionId: pin.versionId } },
    { field: 'spec hash', change: { specHash: pin.specHash } },
    { field: 'lost reply', error: new Error('lost declaration response') },
  ])('retains the uploaded declaration after an unverified $field', row =>
    Effect.gen(function* () {
      const { inputs, record, runId } = yield* ownerWorkspace;
      request.mockResolvedValueOnce(Response.json(pin));
      const owners = yield* prepareOwnerReleaseBindings(...inputs, new Map());
      if (row.error) {
        request.mockRejectedValueOnce(row.error);
      } else {
        request.mockResolvedValueOnce(
          Response.json({ identity: { ...next, ...row.change }, releaseSpec }),
        );
      }
      const failure = yield* Effect.exit(owners.publishOwnerReleases());
      expect(Exit.findErrorOption(failure)).toMatchObject({
        value: { code: 'zerospin-owner-release-deployment-unverified' },
      });
      expect(publish).toHaveBeenCalledTimes(1);
      expect(yield* record.read).toEqual({
        runId,
        instanceId: project.instanceId,
        owner: { specHash: updatedSpec.hash, releaseSpec },
      });
    }),
  );

  it.effect(
    'clears the upload only after a definitive declaration mismatch',
    () =>
      Effect.gen(function* () {
        const { inputs, record } = yield* ownerWorkspace;
        request
          .mockResolvedValueOnce(Response.json(pin))
          .mockResolvedValueOnce(
            Response.json({ identity: next, releaseSpec: previousSpec }),
          );
        const owners = yield* prepareOwnerReleaseBindings(...inputs, new Map());
        const failure = yield* Effect.exit(owners.publishOwnerReleases());
        expect(Exit.findErrorOption(failure)).toMatchObject({
          value: { code: 'zerospin-owner-release-declaration-mismatch' },
        });
        expect(publish).toHaveBeenCalledTimes(1);
        expect(yield* record.read).toBeUndefined();
      }),
  );
});

layer(noProcesses)('serving System preflight', it => {
  const checkpoints = { supportsAggregateBranchCheckpoints: undefined };
  const aggregateError = 'aggregate-branch-storage-unverified';
  const paging = { supportsServiceBranchPaging: undefined };
  const serviceError = 'service-branch-storage-reset-required';
  const empty = makeSystemSpec({
    system: makeSystem({ name: 'recovery-test', aggregates: {} }),
  });
  beforeEach(() => {
    wrangler.mockReturnValue(wranglerJson(promoted));
    systemApi.getRepoRegistrations.mockReturnValue(Effect.succeed([]));
  });

  it.effect(
    'refuses to strand an unselected Agent namespace even with a matching layout marker',
    () =>
      Effect.gen(function* () {
        const retired = namespace({
          name: getAgentNamespaceBindingName(
            'SERVICE_AGENT_VERSION_CHAIN',
            'promotion',
            'reservations',
          ),
          class_name: 'ServiceAgentVersionChain',
        });
        wrangler.mockImplementation((_, args) =>
          args[0] === 'deployments'
            ? wranglerJson(promoted)
            : version('candidate', [layout, ...systemNamespaces(), retired]),
        );
        const failure = yield* Effect.exit(deployWranglerFn());
        expect(Exit.findErrorOption(failure)).toMatchObject({
          value: { code: 'zerospin-agent-worker-namespace-unverified' },
        });
        expect(systemApi.getRepoTableRows).not.toHaveBeenCalled();
        expect(commands()).toEqual([
          status,
          status,
          ['versions', 'view', 'candidate', '--json'],
        ]);
        expect(request).not.toHaveBeenCalled();
        expect(publish).not.toHaveBeenCalled();
        expect(acceptSystemSpec).not.toHaveBeenCalled();
      }),
  );

  it.effect.each([
    ['pending', { acceptedOwnerReleases: [], incumbentSystemSpec: null }],
    ['accepted', { acceptedOwnerReleases: [pin], incumbentSystemSpec: spec }],
  ] as const)('recognizes %s pins without Aggregate storage', ([, facts]) =>
    Effect.gen(function* () {
      const workspace = yield* openWranglerDeploymentWorkspace(project);
      const serving = { ...preflight, ...checkpoints, ...facts };
      preflightDeployment.mockReturnValue(Effect.succeed(serving));
      wrangler.mockImplementation((_, args) =>
        args[0] === 'deployments'
          ? wranglerJson(promoted)
          : version('candidate'),
      );
      const result = yield* verifyServingSystem({
        workspace,
        deployment: promoted,
        priorTraffic: promoteIntent,
      });
      expect(result).toMatchObject({ versionId: 'candidate', ...facts });
    }),
  );

  const invalidPins = { acceptedOwnerReleases: [{}] };
  const actors = { supportsUserBoundActorStorage: undefined };
  const obsolete = { storageLayout: 'current-aggregate-access-v1' };
  const retired = { ...paging, acceptedOwnerReleases: [pin] };
  it.effect.each<
    [string, object, string, { serving?: typeof spec; catalog?: string }?]
  >([
    ['owner pins', invalidPins, 'zerospin-owner-release-pins-unavailable'],
    ['Service declarations', paging, serviceError],
    ['retired Service', retired, serviceError, { serving: empty }],
    ['Actor projections', actors, 'actor-user-projection-storage-unverified'],
    ['storage layout', obsolete, 'system-worker-storage-layout-incompatible'],
    [
      'Actor projection addresses and subscriber cursors',
      { storageLayout: 'actor-execution-access-v1' },
      'system-worker-storage-layout-incompatible',
    ],
    [
      'serving Aggregate',
      checkpoints,
      aggregateError,
      { serving: shoppingSpec },
    ],
    [
      'retired Aggregate',
      checkpoints,
      aggregateError,
      { catalog: JSON.stringify(shoppingSpec) },
    ],
    ['retained catalog', checkpoints, aggregateError, { catalog: '{}' }],
    ['AggregateChain', checkpoints, aggregateError],
    ['AggregateVersionRepo', checkpoints, aggregateError],
    ['AggregateVersionChain', checkpoints, aggregateError],
  ])(
    'rejects incompatible %s before preparing a candidate',
    ([field, facts, cause, overrides]) =>
      Effect.gen(function* () {
        preflightDeployment.mockReturnValue(
          Effect.succeed({ ...preflight, ...facts }),
        );
        if (overrides?.serving) {
          systemApi.makeSystemSpec.mockReturnValue(
            Effect.succeed(overrides.serving),
          );
        }
        if (overrides?.catalog) {
          systemApi.getRepoTableRows.mockReturnValue(
            catalog(overrides.catalog),
          );
        }
        systemApi.getRepoRegistrations.mockImplementation(({ repoType }) =>
          Effect.succeed(
            repoType === field ? [{ repoName: 'retired-aggregate' }] : [],
          ),
        );

        const failure = yield* Effect.exit(deployWranglerFn());
        expect(Exit.findErrorOption(failure)).toMatchObject({
          value: {
            code: 'zerospin-deployment-preflight-rejected',
            cause: expect.stringContaining(cause),
          },
        });
        expect(commands()).toEqual([status]);
        expect(request).not.toHaveBeenCalled();
        expect(publish).not.toHaveBeenCalled();
        expect(acceptSystemSpec).not.toHaveBeenCalled();
      }),
  );
});

layer(noProcesses)('deployWranglerFn', it => {
  const serving = {
    ...preflight,
    versionId: 'incumbent',
    incumbentSystemSpec: olderSpec,
    acceptedOwnerReleases: [pin],
  };
  const promotedPreflight = { ...serving, versionId: 'candidate' };
  let current: IWorkerDeployment;
  const writes = vi.fn();
  let interruptPromotion: boolean;
  beforeEach(() => {
    interruptPromotion = false;
    current = servingVersion('incumbent');
    const bindings = [layout, ownerBinding, ...systemNamespaces()];
    publish.mockReturnValue(Effect.succeed('candidate'));
    wrangler.mockImplementation((workspace, args) => {
      if (args[0] === 'deployments') return wranglerJson(current);
      if (args[1] === 'view') return version(args[2]!, bindings);
      return Effect.gen(function* () {
        const record = systemTrafficRecord(workspace, accountId);
        writes(args, yield* record.read.pipe(Effect.orDie));
        if (interruptPromotion && args.includes('candidate@100%')) {
          return yield* wranglerJson({});
        }
        const annotations = { 'workers/message': args.at(-1)! };
        current = args.includes('candidate@100%')
          ? { ...promoted, annotations }
          : { ...staged, annotations, versions: staged.versions.toReversed() };
        return yield* wranglerJson({});
      });
    });
    request
      .mockResolvedValueOnce(attestation([pin], 'incumbent'))
      .mockResolvedValueOnce(attestation(pin, 'incumbent'));
    preflightDeployment
      .mockReturnValueOnce(Effect.succeed(serving))
      .mockReturnValueOnce(Effect.succeed(serving));
  });

  it.effect.each(['preparation', 'promotion'] as const)(
    'rejects a retired subscription missing publisher timestamps before %s',
    phase =>
      Effect.gen(function* () {
        const retained = {
          ...globalThis.structuredClone(profileSpec),
          systemName: spec.systemName,
        };
        const fields =
          retained.aggregates.organization?.contractVersions
            .importSelection_memberProfilePublisher?.[1]?.models.profile
            ?.fields;
        if (!fields || !Object.hasOwn(fields, 'createdAt')) {
          expect.fail('Missing Organization profile timestamp');
        }
        Reflect.deleteProperty(fields, 'createdAt');
        retained.hash = hashSystemSpec(retained);
        const currentSpec = JSON.stringify(olderSpec);
        if (phase === 'promotion') {
          systemApi.getRepoTableRows.mockReturnValueOnce(catalog(currentSpec));
        }
        systemApi.getRepoTableRows.mockReturnValue(
          catalog(currentSpec, JSON.stringify(retained)),
        );

        const failure = yield* Effect.exit(deployWranglerFn());
        expect(Exit.findErrorOption(failure)).toMatchObject({
          value: {
            code: 'zerospin-deployment-preflight-rejected',
            cause: expect.stringContaining('system-spec-invalid'),
          },
        });
        if (phase === 'preparation') {
          expect(commands()).toEqual([status]);
          expect(request).not.toHaveBeenCalled();
          expect(publish).not.toHaveBeenCalled();
        } else {
          const traffic = yield* trafficRecord;
          expect(current.versions).toEqual([candidate, incumbent]);
          expect((yield* traffic.read)?.phase).toBe('stage');
        }
        expect(acceptSystemSpec).not.toHaveBeenCalled();
        expect(initialize).not.toHaveBeenCalled();
      }),
  );

  it.effect.each([
    ['System identity', { systemId: 'sys_other' }],
    ['current SystemSpec', { incumbentSystemSpec: spec }],
    [
      'accepted owner pin',
      { acceptedOwnerReleases: [{ ...pin, versionId: 'other' }] },
    ],
  ] as const)(
    'refuses to replay a promotion with a changed %s',
    ([, changed]) =>
      Effect.gen(function* () {
        const traffic = yield* trafficRecord;
        interruptPromotion = true;
        const interrupted = yield* Effect.exit(deployWranglerFn());
        expect(Exit.findErrorOption(interrupted)).toMatchObject({
          value: { code: 'zerospin-system-traffic-write-pending' },
        });
        const saved = yield* traffic.read;
        expect(saved).toMatchObject({
          phase: 'promote',
          preparation: {
            reviewed: {
              systemId: pin.systemId,
              incumbentSpecHash: olderSpec.hash,
              acceptedOwnerReleases: [pin],
            },
          },
        });
        interruptPromotion = false;
        wrangler.mockClear();
        preflightDeployment.mockReturnValue(
          Effect.succeed({ ...serving, ...changed }),
        );
        const retry = yield* Effect.exit(deployWranglerFn());
        expect(Exit.findErrorOption(retry)).toMatchObject({
          value: { code: 'zerospin-deployment-changed' },
        });
        expect(current.id).toBe('staged');
        expect(commands().some(args => args.includes('deploy'))).toBe(false);
        expect(yield* traffic.read).toEqual(saved);
        expect(acceptSystemSpec).not.toHaveBeenCalled();
        expect(initialize).not.toHaveBeenCalled();
      }),
  );

  it.effect('promotes when only the order of retained pins changes', () =>
    Effect.gen(function* () {
      const retired = { ...pin, release: renamed };
      const catalog = { ...serving, acceptedOwnerReleases: [pin, retired] };
      preflightDeployment
        .mockReset()
        .mockReturnValueOnce(Effect.succeed(catalog))
        .mockReturnValueOnce(
          Effect.succeed({
            ...serving,
            acceptedOwnerReleases: [retired, pin],
          }),
        )
        .mockReturnValue(
          Effect.succeed({ ...catalog, versionId: 'candidate' }),
        );
      request
        .mockResolvedValueOnce(attestation([pin]))
        .mockResolvedValueOnce(attestation(pin));
      acceptSystemSpec.mockReturnValue(Effect.void);
      systemApi.getExecutingWorkerVersion.mockReturnValue(
        Effect.succeed('candidate'),
      );
      initialize.mockReturnValue(Effect.void);
      expect(yield* deployWranglerFn()).toMatchObject({
        data: { versionId: 'candidate' },
      });
      expect(acceptSystemSpec).toHaveBeenCalledWith({
        expectedVersionId: 'candidate',
        reviewed: {
          systemId: pin.systemId,
          incumbentSpecHash: olderSpec.hash,
          acceptedOwnerReleases: [pin, retired],
        },
      });
    }),
  );

  it.effect.each([
    [
      'System identity',
      { systemId: 'sys_other' },
      { code: 'zerospin-deployment-changed' },
    ],
    [
      'Actor storage',
      { storageLayout: 'actor-execution-access-v1' },
      {
        code: 'zerospin-deployment-preflight-rejected',
        cause: expect.stringContaining('actor-execution-access-v1'),
      },
    ],
    [
      'the current SystemSpec',
      { incumbentSystemSpec: spec },
      { code: 'zerospin-deployment-changed' },
    ],
    [
      'an accepted owner pin',
      { acceptedOwnerReleases: [] },
      { code: 'zerospin-deployment-changed' },
    ],
  ] as const)(
    'keeps the incumbent serving if %s changes during staging',
    ([, changed, error]) =>
      Effect.gen(function* () {
        preflightDeployment
          .mockReset()
          .mockReturnValueOnce(Effect.succeed(serving))
          .mockReturnValueOnce(Effect.succeed({ ...serving, ...changed }));
        const traffic = yield* trafficRecord;
        const failure = yield* Effect.exit(deployWranglerFn());
        expect(Exit.findErrorOption(failure)).toMatchObject({ value: error });
        expect(current.versions).toEqual([candidate, incumbent]);
        expect((yield* traffic.read)?.phase).toBe('stage');
        expect(acceptSystemSpec).not.toHaveBeenCalled();
        expect(initialize).not.toHaveBeenCalled();
      }),
  );

  it.effect.each([
    ['stale version', serving, pin, 'zerospin-deployment-changed'],
    [
      'a changed System identity',
      { ...promotedPreflight, systemId: 'sys_other' },
      pin,
      'zerospin-deployment-changed',
    ],
    [
      'a changed current SystemSpec',
      { ...promotedPreflight, incumbentSystemSpec: spec },
      pin,
      'zerospin-deployment-changed',
    ],
    [
      'a changed accepted owner pin',
      { ...promotedPreflight, acceptedOwnerReleases: [] },
      pin,
      'zerospin-deployment-changed',
    ],
    [
      'wrong owner',
      promotedPreflight,
      { ...pin, versionId: 'wrong-owner' },
      'zerospin-owner-release-binding-changed',
    ],
  ] as const)('stops after promotion for %s', ([, runtime, identity, code]) =>
    Effect.gen(function* () {
      const traffic = yield* trafficRecord;
      preflightDeployment.mockReturnValue(Effect.succeed(runtime));
      acceptSystemSpec.mockReturnValue(
        Effect.fail(makeZerospinError('system-spec-not-accepted')),
      );
      request
        .mockResolvedValueOnce(attestation([pin]))
        .mockResolvedValueOnce(attestation(identity));
      const failure = yield* Effect.exit(deployWranglerFn());
      expect(Exit.findErrorOption(failure)).toMatchObject({ value: { code } });
      expect(current.id).toBe('promoted');
      expect(preflightDeployment).toHaveBeenCalledTimes(3);
      expect(acceptSystemSpec).not.toHaveBeenCalled();
      expect(initialize).not.toHaveBeenCalled();
      expect(yield* traffic.read).toMatchObject({
        phase: 'promote',
        versions: promoted.versions,
      });
    }),
  );

  it.effect(
    'keeps the promotion for recovery when an Agent installation fails',
    () =>
      Effect.gen(function* () {
        const traffic = yield* trafficRecord;
        preflightDeployment.mockReturnValue(Effect.succeed(promotedPreflight));
        request
          .mockResolvedValueOnce(attestation([pin]))
          .mockResolvedValueOnce(attestation(pin));
        acceptSystemSpec.mockReturnValue(Effect.void);
        systemApi.getExecutingWorkerVersion.mockReturnValue(
          Effect.succeed('candidate'),
        );
        initialize.mockReturnValue(
          Effect.fail(
            makeZerospinError({
              code: 'agent-initialization-failed',
              message: 'aggregate-expiry on acc_batch_123 failed to import',
            }),
          ),
        );
        const failure = yield* Effect.exit(deployWranglerFn());
        expect(Exit.findErrorOption(failure)).toMatchObject({
          value: {
            code: 'zerospin-deployment-readiness-failed',
            cause: expect.stringContaining('acc_batch_123'),
          },
        });
        expect(current.id).toBe('promoted');
        expect(yield* traffic.read).toMatchObject({
          phase: 'promote',
          versions: promoted.versions,
        });
      }),
  );

  // 1. Replace a settled stage. 2. Check verification order. 3. Finish only on the same deployment.
  it.effect.each([
    { rollout: 'stable', replaced: false },
    { rollout: 'replaced', replaced: true },
  ])(
    'verifies the $rollout deployment again after initialization',
    ({ replaced }) =>
      Effect.gen(function* () {
        const traffic = yield* trafficRecord;
        // 1. The older candidate has no traffic. Stage the new disk build.
        const versions = [incumbent, { ...candidate, version_id: 'discarded' }];
        current = {
          ...staged,
          id: 'older',
          versions,
          annotations: { 'workers/message': 'prior-stage' },
        };
        yield* traffic.write({
          phase: 'stage',
          message: 'prior-stage',
          priorDeploymentId: 'previous',
          versions,
        });
        preflightDeployment.mockImplementation(() =>
          Effect.succeed({
            ...promotedPreflight,
            versionId: current.versions[0]?.version_id,
          }),
        );
        request
          .mockResolvedValueOnce(attestation([pin]))
          .mockResolvedValueOnce(attestation(pin));
        acceptSystemSpec.mockReturnValue(Effect.void);
        systemApi.getExecutingWorkerVersion.mockReturnValue(
          Effect.succeed('candidate'),
        );
        const started = yield* Deferred.make<void>();
        const ready = yield* Deferred.make<void>();
        initialize.mockReturnValue(
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(ready)),
          ),
        );

        // 2. Block initialization until the verified executable is assigned.
        const deployment = yield* Effect.forkChild(deployWranglerFn());
        yield* Deferred.await(started);
        expect(deployment.pollUnsafe()).toBeUndefined();
        expect(current.id).toBe('promoted');
        expect(publish).toHaveBeenCalledTimes(1);
        const message = writes.mock.calls[0]![0].at(-1);
        expect(message).toMatch(/^zerospin-stage-/);
        expect(writes.mock.calls[0]).toEqual([
          [
            'versions',
            'deploy',
            'incumbent@100%',
            'candidate@0%',
            '--yes',
            '--message',
            message,
          ],
          {
            phase: 'stage',
            priorDeploymentId: 'older',
            message,
            versions: staged.versions,
          },
        ]);
        const saved = yield* traffic.read;
        expect(saved).toMatchObject({
          phase: 'promote',
          priorDeploymentId: staged.id,
          versions: promoted.versions,
        });
        const expected = { expectedVersionId: 'candidate' };
        const requests = request.mock.calls.map(
          ([url, options]) => new Request(url, options),
        );
        expect(requests.map(r => r.method)).toEqual([
          'GET',
          'POST',
          'GET',
          'POST',
        ]);
        for (const r of requests) {
          expect(r.url).toBe(
            'https://binding.example/__zerospin/verify-owner-release-binding',
          );
          expect(r.headers.get('Authorization')).toBe('Bearer test-secret');
          expect(r.redirect).toBe('error');
          if (r.method === 'POST') {
            expect(yield* Effect.promise(() => r.json())).toEqual(release);
          }
        }
        expect(acceptSystemSpec).toHaveBeenCalledWith({
          ...expected,
          reviewed: {
            systemId: pin.systemId,
            incumbentSpecHash: olderSpec.hash,
            acceptedOwnerReleases: [pin],
          },
        });
        expect(acceptSystemSpec.mock.invocationCallOrder[0]).toBeGreaterThan(
          request.mock.invocationCallOrder[3]!,
        );
        expect(systemApi.getExecutingWorkerVersion).toHaveBeenCalledAfter(
          acceptSystemSpec,
        );
        expect(initialize).toHaveBeenCalledAfter(
          systemApi.getExecutingWorkerVersion,
        );
        expect(initialize).toHaveBeenCalledWith(expected);
        // 3. Keep the intent when traffic changes during initialization.
        if (replaced) current = { ...current, id: 'replaced' };
        yield* Deferred.succeed(ready, undefined);
        const result = yield* Fiber.await(deployment);
        expect(commands().at(-1)).toEqual(status);
        if (replaced) {
          expect(Exit.findErrorOption(result)).toMatchObject({
            value: { code: 'zerospin-deployment-changed' },
          });
          expect(yield* traffic.read).toEqual(saved);
        } else {
          expect(result).toMatchObject({
            _tag: 'Success',
            value: { data: { workerName, versionId: 'candidate' } },
          });
          expect(yield* traffic.read).toBeUndefined();
        }
      }),
  );
});

layer(noProcesses)('SystemWorker promotion recovery', it => {
  const changed = 'zerospin-deployment-changed';
  const unverified = 'zerospin-owner-release-binding-verification-failed';
  const bindingChanged = 'zerospin-owner-release-binding-changed';
  const specMismatch = 'zerospin-deployment-system-spec-mismatch';
  const moved = 'zerospin-agent-worker-namespace-changed';
  const namespaceError = 'zerospin-agent-worker-namespace-unverified';
  const oldLayout = 'system-worker-storage-layout-incompatible';
  const namespace = {
    name: 'SYSTEM_REPO',
    class_name: 'SystemRepo',
    namespaceId: 'original',
  };
  const binding = {
    type: 'durable_object_namespace',
    name: 'SYSTEM_REPO',
    class_name: 'SystemRepo',
    namespace_id: 'original',
  };

  it.effect.each<
    [
      string,
      {
        owner?: Partial<IWorkerVersionBinding>;
        root?: Partial<IWorkerVersionBinding>;
        runtime?: Partial<typeof preflight>;
        declaration?: typeof spec;
        pins?: (typeof pin)[];
        manifestVersion?: string;
        probeVersion?: string;
        identity?: Partial<typeof pin>;
      },
      string,
    ]
  >([
    ['owner binding name', { owner: { name: 'other' } }, bindingChanged],
    ['binding type', { owner: { type: 'plain_text' } }, bindingChanged],
    ['bound service', { owner: { service: 'other' } }, bindingChanged],
    ['environment', { owner: { environment: 'dev' } }, bindingChanged],
    ['entrypoint', { owner: { entrypoint: 'other' } }, bindingChanged],
    ['namespace name', { root: { name: 'wrong' } }, namespaceError],
    ['namespace type', { root: { type: 'service' } }, namespaceError],
    ['absent namespace ID', { root: { namespace_id: '' } }, namespaceError],
    ['namespace ID', { root: { namespace_id: 'changed' } }, moved],
    ['namespace class', { root: { class_name: 'Other' } }, namespaceError],
    ['namespace script', { root: { script_name: 'other' } }, namespaceError],
    ['preflight version', { runtime: { versionId: 'stale' } }, changed],
    ['bootstrap flag', { runtime: { bootstrap: true } }, changed],
    ['storage layout', { runtime: { storageLayout: 'old' } }, oldLayout],
    ['SystemSpec hash', { declaration: olderSpec }, specMismatch],
    [
      'SystemSpec content',
      { declaration: { ...olderSpec, hash: spec.hash } },
      specMismatch,
    ],
    ['manifest pins', { pins: [] }, specMismatch],
    ['manifest version', { manifestVersion: 'stale' }, unverified],
    ['probe version', { probeVersion: 'stale' }, unverified],
    ['release name', { identity: { release: renamed } }, unverified],
    ['release version', { identity: { release: upgraded } }, unverified],
    ['owner version', { identity: { versionId: 'stale' } }, bindingChanged],
    ['owner hash', { identity: { specHash: spec.hash } }, bindingChanged],
  ])('keeps the promotion pending for a different %s', ([, row, code]) =>
    Effect.gen(function* () {
      const traffic = yield* trafficRecord;
      const saved = {
        ...promoteIntent,
        preparation: { ...preparation, namespaces: [namespace] },
      };
      yield* traffic.write(saved);
      wrangler.mockImplementation((_, args) =>
        args[0] === 'deployments'
          ? wranglerJson(promoted)
          : version('candidate', [
              { ...ownerBinding, ...row.owner },
              { ...binding, ...row.root },
            ]),
      );
      preflightDeployment
        .mockReturnValueOnce(Effect.succeed(preflight))
        .mockReturnValue(Effect.succeed({ ...preflight, ...row.runtime }));
      systemApi.makeSystemSpec.mockReturnValue(
        Effect.succeed(row.declaration ?? spec),
      );
      request
        .mockResolvedValueOnce(
          attestation(row.pins ?? [pin], row.manifestVersion),
        )
        .mockResolvedValueOnce(
          attestation({ ...pin, ...row.identity }, row.probeVersion),
        );

      const refusal = yield* Effect.exit(deployWranglerFn());
      expect(Exit.findErrorOption(refusal)).toMatchObject({ value: { code } });
      expect(acceptSystemSpec).not.toHaveBeenCalled();
      expect(initialize).not.toHaveBeenCalled();
      expect(publish).not.toHaveBeenCalled();
      expect(commands().some(args => args.includes('deploy'))).toBe(false);
      expect(yield* traffic.read).toEqual(saved);
    }),
  );
});
