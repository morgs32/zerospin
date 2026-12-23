import { mapValues } from 'es-toolkit';

import type { IAgentRelease } from '../../../agent/AgentReleaseSchema.ts';
import {
  resolveAgentCommand,
  type IAgentCommandRef,
} from '../../../agent/makeAgentCommandRef.ts';
import type { IAnyAggregateRelease } from '../../../aggregate/types.ts';
import type {
  IAnyContracts,
  IContractRelease,
} from '../../../contracts/types.ts';
import { validateContractModels } from '../../../declaration/validateActorContracts.ts';
import { validateModelVisibility } from '../../../declaration/validateModelVisibility.ts';
import { getReleaseContinuationContracts } from '../../../declaration/validateReleaseContinuations.ts';
import type { IAnyServiceRelease } from '../../../service/types.ts';
import type { ISystem } from '../../types.ts';

/** The type-only declaration named by each reference must match its registered owner's contract. */
type ICheckedAgentRelease<
  AGENT,
  OWNER,
  VERSION_FIELD extends PropertyKey,
> = AGENT extends { contracts: infer GRANTS } & Record<
  VERSION_FIELD,
  infer V extends number
>
  ? OWNER extends {
      releases: Record<V, { contracts: infer CONTRACTS extends IAnyContracts }>;
    }
    ? {
        contracts: {
          [K in keyof GRANTS]: K extends keyof CONTRACTS
            ? IAgentCommandRef<CONTRACTS[K]>
            : never;
        };
      }
    : never
  : never;

export type ICheckedAgentGrants<
  OWNER,
  IDENTITY,
  VERSION_FIELD extends 'aggregateVersion' | 'serviceVersion',
> = OWNER extends { agents: infer AGENTS }
  ? {
      [A in keyof AGENTS]: IDENTITY & { agentName: A } & ICheckedAgentRelease<
          AGENTS[A],
          OWNER,
          VERSION_FIELD
        >;
    }
  : never;

/** Agent declarations bind an exact owner release without entering its immutable composition. */
export function validateAgentReleases(system: ISystem): void {
  mapValues(system.aggregates, ({ agents, releases }, aggregateName) =>
    mapValues(agents ?? {}, (agent, agentName) => {
      const release = releases[agent.aggregateVersion];
      if (
        agent.agentName !== agentName ||
        agent.aggregateName !== aggregateName ||
        release === undefined
      ) {
        throw new Error(
          'Aggregate Agent must bind its exact registered owner release',
        );
      }
      validateSessionDefinition(agent, release);
    }),
  );
  mapValues(system.services, ({ agents, releases }, serviceName) =>
    mapValues(agents ?? {}, (agent, agentName) => {
      const release = releases[agent.serviceVersion];
      if (
        agent.agentName !== agentName ||
        agent.serviceName !== serviceName ||
        release === undefined
      ) {
        throw new Error(
          'Service Agent must bind its exact registered owner release',
        );
      }
      validateSessionDefinition(agent, release);
    }),
  );
}

function validateSessionDefinition(
  agent: IAgentRelease,
  owner: IAnyAggregateRelease | IAnyServiceRelease,
) {
  mapValues(agent.db.models, (model, name) =>
    validateModelVisibility({
      model,
      canonicalModel: owner.models[name],
      context: `Agent ${agent.agentName}`,
    }),
  );
  const continuationNames = new Set(
    getReleaseContinuationContracts(owner).map(
      contract => contract.commandName,
    ),
  );
  mapValues(agent.contracts, ref => {
    const contract = resolveAgentCommand<IContractRelease>(
      ref,
      owner.contracts,
    );
    if (contract === undefined || continuationNames.has(ref.commandName)) {
      throw new Error(
        `Agent command ${ref.commandName}@${ref.version} must be a claims-free ordinary contract declared on its exact owner release`,
      );
    }
    validateContractModels({
      entry: contract,
      models: agent.db.models,
      context: `Agent ${agent.agentName}`,
    });
  });
}
