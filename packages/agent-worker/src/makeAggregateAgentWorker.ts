import type { IAggregateAgentRelease } from '@zerospin/core/agent/types';
import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { finalizeContractLineage } from '@zerospin/core/contracts/make/constructContractRelease';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import {
  AgentEnrollmentWorker,
  AggregateAgentVersionChain,
  AggregateAgentVersionRepo,
} from '@zerospin/system-worker';
import {
  agentWorkerConfig,
  type IAgentWorkerConfig,
} from '@zerospin/system-worker/makeDORepo/makeDORepo';
import { getHostedReleaseIdentity } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { env } from 'cloudflare:workers';

import { AggregateAgentNodeRepo } from './AggregateAgentNodeRepo.js';

/** Install only the selected executable and its declared owner in these physical namespaces. */
export function makeAggregateAgentWorker({
  agentRelease,
  aggregateRelease,
}: {
  agentRelease: IAggregateAgentRelease;
  aggregateRelease: IAnyAggregateRelease;
}): ReturnType<typeof bindAggregateAgentWorker> {
  if (
    agentRelease.aggregateName !== aggregateRelease.name ||
    agentRelease.aggregateVersion !== aggregateRelease.version
  ) {
    throw new Error('Agent and owner release identity mismatch');
  }
  for (const contract of Object.values(aggregateRelease.contracts)) {
    finalizeContractLineage(contract);
  }
  const systemSpecHash = env.ZEROSPIN_SYSTEM_SPEC_HASH;
  const name = env.ZEROSPIN_SYSTEM_NAME;
  if ((!systemSpecHash && !env.ZEROSPIN_HOSTED_REGISTRATION) || !name) {
    throw new Error(
      'AgentWorker requires the System name and accepted SystemSpec hash',
    );
  }
  const config = {
    ...makeConfig({
      system: {
        name,
        services: {},
        serviceAgents: {},
        aggregates: {
          [aggregateRelease.name]: {
            releases: { [aggregateRelease.version]: aggregateRelease },
          },
        },
        aggregateAgents: {
          [aggregateRelease.name]: {
            [agentRelease.agentName]: {
              active: agentRelease.agentVersion,
              releases: { [agentRelease.agentVersion]: agentRelease },
            },
          },
        },
      },
    }),
    systemSpecHash,
  };
  return {
    ...bindAggregateAgentWorker(config),
    AgentWorker: class extends AgentEnrollmentWorker {
      getHostedReleaseIdentity() {
        return getHostedReleaseIdentity({
          aggregateName: agentRelease.aggregateName,
          aggregateVersion: agentRelease.aggregateVersion,
          agentName: agentRelease.agentName,
          agentVersion: agentRelease.agentVersion,
        });
      }
    },
  };
}

export function bindAggregateAgentWorker(config: IAgentWorkerConfig): {
  AgentWorker: typeof AgentEnrollmentWorker;
  AggregateAgentVersionChain: typeof AggregateAgentVersionChain;
  AggregateAgentVersionRepo: typeof AggregateAgentVersionRepo;
  AggregateAgentNodeRepo: typeof AggregateAgentNodeRepo;
} {
  return {
    AgentWorker: AgentEnrollmentWorker,
    AggregateAgentNodeRepo: class extends AggregateAgentNodeRepo {
      static override readonly [agentWorkerConfig] = config;
    },
    AggregateAgentVersionRepo: class extends AggregateAgentVersionRepo {
      static override readonly [agentWorkerConfig] = config;
    },
    AggregateAgentVersionChain: class extends AggregateAgentVersionChain {
      static override readonly [agentWorkerConfig] = config;
    },
  };
}
