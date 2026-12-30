import { mapValues } from 'es-toolkit';

import type { IAgentRelease } from '../../../agent/AgentReleaseSchema.ts';
import type { IAnyAggregateRelease } from '../../../aggregate/types.ts';
import type { IAnyContracts } from '../../../contracts/types.ts';
import {
  visibleModels,
  type IVisibleModels,
} from '../../../models/selectionModels.ts';
import type { IAnyModels } from '../../../models/types.ts';
import type { IAnyServiceRelease } from '../../../service/types.ts';
import type { ISystem } from '../../types.ts';

type ICheckedAgentRelease<
  AGENT,
  OWNER,
  VERSION_FIELD extends PropertyKey,
> = AGENT extends { commandSchedules: infer SCHEDULES } & Record<
  VERSION_FIELD,
  infer V extends number
>
  ? OWNER extends {
      releases: Record<
        V,
        {
          contracts: infer CONTRACTS extends IAnyContracts;
          models: infer MODELS extends IAnyModels;
          subscriptions: infer SOURCES;
        }
      >;
    }
    ? {
        commandSchedules: {
          [NAME in keyof SCHEDULES]: SCHEDULES[NAME] extends {
            model: {
              modelName: infer MODEL extends keyof IVisibleModels<
                MODELS,
                SOURCES
              >;
            };
          }
            ? NAME extends keyof CONTRACTS
              ? {
                  contract: CONTRACTS[NAME];
                  model: IVisibleModels<MODELS, SOURCES>[MODEL];
                }
              : never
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
      validateCommandSchedules(agent, release);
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
      validateCommandSchedules(agent, release);
    }),
  );
}

function validateCommandSchedules(
  agent: IAgentRelease,
  owner: IAnyAggregateRelease | IAnyServiceRelease,
) {
  const models = visibleModels(owner);
  mapValues(agent.commandSchedules, ({ contract, model }, name) => {
    if (owner.contracts[name] !== contract) {
      throw new Error(
        `Agent ${agent.agentName} schedule ${name} must reference its exact registered contract`,
      );
    }
    if (models[model.modelName] !== model) {
      throw new Error(
        `Agent ${agent.agentName} schedule ${name} must reference its exact registered model`,
      );
    }
  });
}
