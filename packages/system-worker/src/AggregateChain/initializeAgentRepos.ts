import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import { getAggregateAgentRepo } from '../AggregateAgentRepo/getAggregateAgentRepo.js';

/** Child initialization runs from recovery after the AggregateChain constructor gate opens. */
export const initializeAgentRepos = Effect.fn(
  'AggregateChain.initializeAgentRepos',
)(function* (key: {
  systemId: string;
  aggregateId: string;
  aggregateName: string;
}) {
  const systemRepo = env.SYSTEM_REPO.getByName('system');
  const selections = yield* Effect.promise(() =>
    systemRepo.getAggregateAgentInstallationsForStartup(
      key.aggregateName,
      key.aggregateId,
    ),
  );
  for (const { agentName, ...binding } of selections) {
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
