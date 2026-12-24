import type { IDb } from '@zerospin/core/drizzle/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import { readActiveProducerPosition } from '../agentNodeProducer/agentNodeProducerPosition.js';
import { getAggregateAgentRepo } from '../AggregateAgentRepo/getAggregateAgentRepo.js';

import type { aggregateChainDbConfig } from './aggregateChainDbConfig.js';

/** Child initialization runs from recovery after the AggregateChain constructor gate opens. */
export const initializeAgentRepos = Effect.fn(
  'AggregateChain.initializeAgentRepos',
)(function* (props: {
  key: {
    systemId: string;
    aggregateId: string;
    aggregateName: string;
  };
  db: IDb<typeof aggregateChainDbConfig>;
}) {
  const { key, db } = props;
  const systemRepo = env.SYSTEM_REPO.getByName('system');
  const selections = yield* Effect.promise(() =>
    systemRepo.getAggregateAgentInstallationsForStartup(
      key.aggregateName,
      key.aggregateId,
    ),
  );
  for (const { agentName, ...binding } of selections) {
    // A cold Chain can be opened by a sibling's retry. Its active producers
    // already have recovery armed in their own AgentRepos.
    const position = yield* readActiveProducerPosition(
      db,
      agentName,
      binding.agentVersion,
    ).pipe(Effect.result);
    if (position._tag === 'Success') continue;
    const repo = yield* getAggregateAgentRepo({
      key: { ...key, agentName },
    });
    const failure = yield* Effect.promise(() =>
      repo.initialize({ expectedBinding: binding }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    if (failure !== null) {
      yield* Effect.promise(() =>
        systemRepo.recordFailedAggregateAgentInstallation({
          aggregateName: key.aggregateName,
          aggregateId: key.aggregateId,
          agentName,
          ...binding,
        }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
    }
  }
});
