import type { IServiceAgentRelease } from '@zerospin/core/agent/types';
import { finalizeContractLineage } from '@zerospin/core/contracts/make/constructContractRelease';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import {
  AgentEnrollmentWorker,
  ServiceAgentVersionChain,
  ServiceAgentVersionRepo,
} from '@zerospin/system-worker';
import {
  agentWorkerConfig,
  type IAgentWorkerConfig,
} from '@zerospin/system-worker/makeDORepo/makeDORepo';
import { env } from 'cloudflare:workers';

import { bindHostedServiceAgentHistory } from './bindHostedServiceAgentHistory.js';
import { ServiceAgentNodeRepo } from './ServiceAgentNodeRepo.js';

/** Install only the selected executable and its declared owner in these physical namespaces. */
export function makeServiceAgentWorker({
  agentRelease,
  serviceRelease,
}: {
  agentRelease: IServiceAgentRelease;
  serviceRelease: IAnyServiceRelease;
}): ReturnType<typeof bindServiceAgentWorker> {
  if (
    agentRelease.serviceName !== serviceRelease.name ||
    agentRelease.serviceVersion !== serviceRelease.version
  ) {
    throw new Error('Agent and owner release identity mismatch');
  }
  for (const contract of Object.values(serviceRelease.contracts)) {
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
        aggregates: {},
        aggregateAgents: {},
        services: {
          [serviceRelease.name]: {
            releases: { [serviceRelease.version]: serviceRelease },
          },
        },
        serviceAgents: {
          [serviceRelease.name]: {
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
  const workers = bindServiceAgentWorker(config);
  return {
    ...workers,
    ServiceAgentVersionChain: bindHostedServiceAgentHistory(
      workers.ServiceAgentVersionChain,
      agentRelease,
    ),
    AgentWorker: class extends AgentEnrollmentWorker {
      protected override get hostedRelease() {
        return {
          serviceName: agentRelease.serviceName,
          serviceVersion: agentRelease.serviceVersion,
          agentName: agentRelease.agentName,
          agentVersion: agentRelease.agentVersion,
        };
      }
    },
  };
}

export function bindServiceAgentWorker(config: IAgentWorkerConfig): {
  AgentWorker: typeof AgentEnrollmentWorker;
  ServiceAgentVersionChain: typeof ServiceAgentVersionChain;
  ServiceAgentVersionRepo: typeof ServiceAgentVersionRepo;
  ServiceAgentNodeRepo: typeof ServiceAgentNodeRepo;
} {
  return {
    AgentWorker: AgentEnrollmentWorker,
    ServiceAgentNodeRepo: class extends ServiceAgentNodeRepo {
      static override readonly [agentWorkerConfig] = config;
    },
    ServiceAgentVersionRepo: class extends ServiceAgentVersionRepo {
      static override readonly [agentWorkerConfig] = config;
    },
    ServiceAgentVersionChain: class extends ServiceAgentVersionChain {
      static override readonly [agentWorkerConfig] = config;
    },
  };
}
