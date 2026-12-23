import fs from 'node:fs/promises';
import path from 'node:path';

import {
  getAgentNamespaceBindingName,
  getOwnerReleaseBindingName,
  type IOwnerRelease,
} from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError, prettyUnknownFailure } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import * as Effect from 'effect/Effect';

import {
  aggregateAgentBindings,
  makeAgentWranglerConfig,
  serviceAgentBindings,
} from '../../makeWranglerConfig.js';

import { activateWorkerVersion } from './activateWorkerVersion.js';
import type { IWranglerDeploymentWorkspace } from './deploymentTypes.js';
import {
  planAgentWorkers,
  readBoundAgents,
  selectedAgentRelease,
  type IDeploymentAgent,
} from './planAgentWorkers.js';
import { readWorkerDeployment } from './readWorkerDeployment.js';
import {
  readWorkerVersionBindings,
  type IWorkerVersionBinding,
} from './readWorkerVersionBindings.js';
import { requireNamespace, type INamespace } from './requireNamespace.js';
import { requireOwnerReleaseBinding } from './requireOwnerReleaseBinding.js';
import { publishWranglerWorkerVersion } from './runWranglerCommand.js';
import { hasServingWorkerVersion } from './stageSystemWorkerUpdate.js';
import { compileAgentWorker } from './writeAgentWorkerEntrypoint.js';

interface IAgentPlacementPlan {
  agent: IDeploymentAgent;
  scriptName: string;
  added: boolean;
}

interface IAgentInspection {
  workspace: IWranglerDeploymentWorkspace;
  servingBindings: readonly IWorkerVersionBinding[];
  plan: IAgentPlacementPlan;
  priorOwner?: IOwnerRelease;
}

/** Read the serving AgentWorker and match both ends of its namespace bindings
 * before provision or upload, even when the selection stays unchanged. */
const inspectAgentWorker = Effect.fn('inspectAgentWorker')(function* (
  props: IAgentInspection,
) {
  const { workspace, servingBindings, plan, priorOwner } = props;
  const { generatedConfig } = workspace.project;
  const main = path.join(workspace.directory, plan.scriptName + '.js');
  const ownerName =
    'aggregateName' in plan.agent
      ? plan.agent.aggregateName
      : plan.agent.serviceName;
  const stableBindingName = (localName: string) =>
    getAgentNamespaceBindingName(localName, ownerName, plan.agent.agentName);
  const stableName = generatedConfig.name;
  const agent = makeAgentWranglerConfig({
    stable: generatedConfig,
    main,
    name: plan.scriptName,
    localBindings:
      'aggregateName' in plan.agent
        ? aggregateAgentBindings
        : serviceAgentBindings,
    application: workspace.project.applicationBindings,
  });
  const bindings: readonly INamespace[] = agent.durable_objects.bindings;
  const local = bindings.filter(binding => binding.script_name === undefined);
  const remote = bindings.filter(binding => binding.script_name !== undefined);
  const existing = servingBindings.filter(binding =>
    local.some(({ name }) => stableBindingName(name) === binding.name),
  );
  const freshPlacement = plan.added && existing.length === 0;
  const original = freshPlacement
    ? []
    : yield* Effect.forEach(local, binding =>
        requireNamespace(
          servingBindings,
          {
            ...binding,
            name: stableBindingName(binding.name),
            script_name: agent.name,
          },
          stableName,
        ),
      );
  const dependencies = yield* Effect.forEach(remote, binding =>
    requireNamespace(servingBindings, binding, stableName),
  );
  const configPath = path.join(workspace.directory, agent.name + '.json');
  yield* Effect.tryPromise({
    try: () => fs.writeFile(configPath, JSON.stringify(agent), { mode: 0o600 }),
    catch: cause =>
      makeZerospinError({
        code: 'zerospin-wrangler-temp-files-write-failed',
        message: 'Failed to prepare the Agent Worker deployment file.',
        cause: prettyUnknownFailure(cause),
      }),
  });

  const agentWorkspace = { ...workspace, configPath };
  const { deployment, workerAbsent } =
    yield* readWorkerDeployment(agentWorkspace);
  const servingVersionId = deployment?.versions[0]?.version_id;
  const fresh = workerAbsent && freshPlacement;
  if (servingVersionId !== undefined) {
    process.stdout.write(
      'Serving Agent Worker ' +
        agent.name +
        ' version ' +
        servingVersionId +
        '\n',
    );
  }
  if (
    !fresh &&
    (servingVersionId === undefined ||
      !hasServingWorkerVersion(deployment, servingVersionId))
  ) {
    return yield* makeZerospinError({
      code: 'zerospin-agent-worker-deployment-changed',
      message: `Could not match one active version of Agent Worker ${agent.name}.`,
    });
  }
  const verifyAgentBindings = Effect.fn('verifyAgentWorkerBindings')(
    function* (props: {
      versionId: string;
      expected: readonly INamespace[];
      pinnedOwner?: IOwnerRelease;
    }) {
      const { versionId, expected, pinnedOwner } = props;
      const bindings = yield* readWorkerVersionBindings(
        agentWorkspace,
        versionId,
      );
      // The serving and staged versions can pin different releases. A fresh
      // provisioning upload precedes owner publication and has no pin yet.
      if (pinnedOwner) {
        yield* requireOwnerReleaseBinding({
          bindings,
          release: pinnedOwner,
          systemWorkerName: stableName,
        });
      }
      yield* Effect.forEach(
        dependencies,
        binding => requireNamespace(bindings, binding, agent.name),
        { discard: true },
      );
      return yield* Effect.forEach(expected, binding =>
        requireNamespace(bindings, binding, agent.name),
      );
    },
  );
  // Stable's remote binding and AgentWorker's local binding must identify the
  // same namespace. Retain the ID on both sides of all later rollouts.
  const expected = local.map(binding => {
    const incumbent = original.find(
      original => original.name === stableBindingName(binding.name),
    );
    return incumbent === undefined
      ? binding
      : { ...binding, namespaceId: incumbent.namespaceId };
  });
  const retained =
    servingVersionId === undefined
      ? expected
      : yield* verifyAgentBindings({
          versionId: servingVersionId,
          expected,
          pinnedOwner: priorOwner,
        });
  return {
    original,
    agent,
    agentWorkspace,
    deployment,
    fresh,
    retained,
    verifyAgentBindings,
    stableBindingName,
  };
});

/** Bound placements can outlive their selection. On recovery a staged
 * AgentWorker can also appear unchanged after catalog acceptance, but its
 * activation record still controls which version to verify. */
export const retainAgentPlacements = Effect.fn('retainAgentPlacements')(
  function* (props: {
    workspace: IWranglerDeploymentWorkspace;
    servingBindings: readonly IWorkerVersionBinding[];
    incumbentSystemSpec: ISystemSpec | null;
    staged?: readonly { scriptName: string }[];
  }) {
    const {
      workspace,
      servingBindings,
      incumbentSystemSpec,
      staged = [],
    } = props;
    const { instanceId, systemSpec } = workspace.project;
    const bound = yield* readBoundAgents({
      instanceId,
      systemName: systemSpec.systemName,
      bindings: servingBindings,
    });
    const plans = planAgentWorkers(
      instanceId,
      incumbentSystemSpec,
      systemSpec,
      bound,
    );
    const stagedNames = new Set(staged.map(worker => worker.scriptName));
    const retainedAgents = yield* Effect.forEach(
      plans.filter(plan => !plan.changed && !stagedNames.has(plan.scriptName)),
      plan =>
        Effect.gen(function* () {
          const { original } = yield* inspectAgentWorker({
            workspace,
            servingBindings,
            plan,
            priorOwner: selectedAgentRelease(incumbentSystemSpec, plan.agent),
          });
          return {
            bindings: original.map(({ name, class_name, script_name }) => ({
              name,
              class_name,
              script_name,
            })),
            namespaces: original,
          };
        }),
    );
    return { retainedAgents, changedPlans: plans.filter(plan => plan.changed) };
  },
);

/** Recovery verifies the saved staged version separately. Its predecessor
 * might already have been replaced when SystemRepo accepted the new catalog. */
export const prepareAgentWorker = makeFn('prepareAgentWorker')(function* (
  props: IAgentInspection,
) {
  const { workspace, plan } = props;
  const selected = selectedAgentRelease(
    workspace.project.systemSpec,
    plan.agent,
  );
  if (!selected) {
    return yield* makeZerospinError({
      code: 'deploy-invalid-config',
      message: `Missing Agent selection for ${plan.scriptName}.`,
    });
  }
  const {
    agent,
    agentWorkspace,
    deployment,
    fresh,
    retained,
    verifyAgentBindings,
    stableBindingName,
  } = yield* inspectAgentWorker(props);
  const { configPath } = agentWorkspace;
  const { main } = agent;
  const compile = yield* Effect.cached(
    Effect.tryPromise({
      try: async () => {
        const javascript = await compileAgentWorker({
          agentReleases: workspace.project.agentReleases,
          directory: workspace.project.cwd,
          entrypoint: main,
          workerName: plan.scriptName,
          agent: selected,
        });
        await fs.writeFile(main, javascript, { mode: 0o600 });
      },
      catch: cause =>
        makeZerospinError({
          code: 'zerospin-worker-build-failed',
          message: 'Could not compile ' + plan.scriptName,
          cause: prettyUnknownFailure(cause),
        }),
    }),
  );
  const upload = (deploy: boolean) =>
    Effect.gen(function* () {
      yield* compile;
      const args = deploy ? ['deploy'] : ['versions', 'upload'];
      args.push('--tag', workspace.runId);
      if (workspace.ownerTelemetrySecretsPath !== undefined) {
        args.push('--secrets-file', workspace.ownerTelemetrySecretsPath);
      }
      return yield* publishWranglerWorkerVersion(agentWorkspace, args, {
        workerName: agent.name,
        recordType: deploy ? 'deploy' : 'version-upload',
      });
    });
  const provision = fresh
    ? Effect.gen(function* () {
        const versionId = yield* upload(true);
        yield* verifyAgentBindings({ versionId, expected: retained });
        const current = (yield* readWorkerDeployment(agentWorkspace))
          .deployment;
        if (!hasServingWorkerVersion(current, versionId)) {
          return yield* makeZerospinError({
            code: 'zerospin-agent-worker-deployment-changed',
            message:
              'Cloudflare did not activate the initial private AgentWorker.',
          });
        }
        process.stdout.write(
          'Initial Agent Worker ' + agent.name + ' version ' + versionId + '\n',
        );
        return current;
      })
    : Effect.succeed(deployment);
  const stage = Effect.fn('stageAgentWorker')(function* (props: {
    incumbent: Effect.Success<typeof provision>;
    services: readonly {
      binding: string;
      service: string;
      environment?: string;
      entrypoint?: string;
    }[];
    recovery?: { versionId: string; priorDeploymentId: string };
  }) {
    const { incumbent, services, recovery } = props;
    const ownerBinding = getOwnerReleaseBindingName(selected);
    yield* Effect.tryPromise({
      try: () =>
        fs.writeFile(
          configPath,
          JSON.stringify({
            ...agent,
            services: [
              ...(agent.services ?? []),
              ...services.filter(service => service.binding === ownerBinding),
            ],
          }),
          { mode: 0o600 },
        ),
      catch: cause =>
        makeZerospinError({
          code: 'zerospin-wrangler-temp-files-write-failed',
          message: 'Failed to write the serving AgentWorker configuration.',
          cause: prettyUnknownFailure(cause),
        }),
    });
    if (!incumbent) {
      return yield* makeZerospinError({
        code: 'zerospin-agent-worker-deployment-changed',
        message: `No incumbent deployment was verified for AgentWorker ${agent.name}.`,
      });
    }
    const versionId = recovery?.versionId ?? (yield* upload(false));
    const priorDeploymentId = recovery?.priorDeploymentId ?? incumbent.id;
    const namespaces = yield* verifyAgentBindings({
      versionId,
      expected: retained,
      pinnedOwner: selected,
    });
    const activate = Effect.fn('activateAgentWorker')(function* () {
      const current = (yield* readWorkerDeployment(agentWorkspace)).deployment;
      if (hasServingWorkerVersion(current, versionId)) return;
      if (current?.id !== priorDeploymentId) {
        return yield* makeZerospinError({
          code: 'zerospin-agent-worker-deployment-changed',
          message: `AgentWorker ${agent.name} changed during preparation.`,
        });
      }
      const serving = yield* activateWorkerVersion(agentWorkspace, {
        workerName: agent.name,
        versionId,
        priorDeploymentId,
      });
      process.stdout.write(
        'Agent Worker ' +
          agent.name +
          ' now serves ' +
          versionId +
          ' in deployment ' +
          serving.id +
          '\n',
      );
    });

    const remoteNamespaces = namespaces.map(
      ({ name, class_name, namespaceId }) => ({
        name: stableBindingName(name),
        class_name,
        script_name: agent.name,
        namespaceId,
      }),
    );
    return {
      preparation: {
        agent: plan.agent,
        scriptName: plan.scriptName,
        versionId,
        priorDeploymentId,
      },
      bindings: remoteNamespaces.map(({ name, class_name, script_name }) => ({
        name,
        class_name,
        script_name,
      })),
      namespaces: remoteNamespaces,
      activate: activate(),
      verifyServing: Effect.gen(function* () {
        const { deployment } = yield* readWorkerDeployment(agentWorkspace);
        if (!hasServingWorkerVersion(deployment, versionId)) {
          return yield* makeZerospinError({
            code: 'zerospin-agent-worker-deployment-changed',
            message: `AgentWorker ${agent.name} no longer serves the staged version ${versionId} after initialization.`,
          });
        }
      }),
    };
  });
  return { provision, stage };
});
