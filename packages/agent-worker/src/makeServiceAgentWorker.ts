import type { IServiceAgentRelease } from '@zerospin/core/agent/types';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { AgentEnrollmentWorker } from '@zerospin/system-worker';
import {
  agentWorkerConfig,
  type IAgentWorkerConfig,
} from '@zerospin/system-worker/makeDORepo/makeDORepo';
import { env } from 'cloudflare:workers';

import { ServiceAgentRepo } from './ServiceAgentRepo.js';

export function makeServiceAgentWorker(props: {
  agentRelease: IServiceAgentRelease;
}): ReturnType<typeof bindServiceAgentWorker> {
  const { agentRelease } = props;
  const { serviceName, serviceVersion, agentName, agentVersion } = agentRelease;
  const systemSpecHash = env.ZEROSPIN_SYSTEM_SPEC_HASH;
  const name = env.ZEROSPIN_SYSTEM_NAME;
  if ((!systemSpecHash && !env.ZEROSPIN_HOSTED_REGISTRATION) || !name) {
    throw new Error(
      'AgentWorker requires the System name and accepted SystemSpec hash',
    );
  }
  const { managedRuntime } = makeConfig({
    system: { name, aggregates: {}, services: {} },
  });
  return {
    ...bindServiceAgentWorker({
      managedRuntime,
      systemSpecHash,
      system: {
        aggregates: {},
        services: { [serviceName]: { agents: { [agentName]: agentRelease } } },
      },
    }),
    AgentWorker: class extends AgentEnrollmentWorker {
      protected override get hostedRelease() {
        return { serviceName, serviceVersion, agentName, agentVersion };
      }
    },
  };
}

export function bindServiceAgentWorker(config: IAgentWorkerConfig): {
  AgentWorker: typeof AgentEnrollmentWorker;
  ServiceAgentRepo: typeof ServiceAgentRepo;
} {
  return {
    AgentWorker: AgentEnrollmentWorker,
    ServiceAgentRepo: class extends ServiceAgentRepo {
      static override readonly [agentWorkerConfig] = config;
    },
  };
}
