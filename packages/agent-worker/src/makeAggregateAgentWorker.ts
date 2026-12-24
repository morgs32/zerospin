import type { IAggregateAgentRelease } from '@zerospin/core/agent/types';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { AgentEnrollmentWorker } from '@zerospin/system-worker';
import {
  agentWorkerConfig,
  type IAgentWorkerConfig,
} from '@zerospin/system-worker/makeDORepo/makeDORepo';
import { env } from 'cloudflare:workers';

import { AggregateAgentRepo } from './AggregateAgentRepo.js';

export function makeAggregateAgentWorker(props: {
  agentRelease: IAggregateAgentRelease;
}): ReturnType<typeof bindAggregateAgentWorker> {
  const { agentRelease } = props;
  const { aggregateName, aggregateVersion, agentName, agentVersion } =
    agentRelease;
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
    ...bindAggregateAgentWorker({
      managedRuntime,
      systemSpecHash,
      system: {
        services: {},
        aggregates: {
          [aggregateName]: { agents: { [agentName]: agentRelease } },
        },
      },
    }),
    AgentWorker: class extends AgentEnrollmentWorker {
      protected override get hostedRelease() {
        return { aggregateName, aggregateVersion, agentName, agentVersion };
      }
    },
  };
}

export function bindAggregateAgentWorker(config: IAgentWorkerConfig): {
  AgentWorker: typeof AgentEnrollmentWorker;
  AggregateAgentRepo: typeof AggregateAgentRepo;
} {
  return {
    AgentWorker: AgentEnrollmentWorker,
    AggregateAgentRepo: class extends AggregateAgentRepo {
      static override readonly [agentWorkerConfig] = config;
    },
  };
}
