import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import { aggregateChainNameUtils } from '../AggregateChain/aggregateChainName.js';
import { bindRepoNamespace } from '../makeDORepo/bindRepoNamespace.js';
import { getAggregateVersionChain } from '../ownerOperations/releaseRepoNamespaces.js';

import type { aggregateVersionChainNameUtils } from './aggregateVersionChainName.js';

const getAggregateChain = bindRepoNamespace(
  aggregateChainNameUtils,
  'AGGREGATE_CHAIN',
);

/** Hosted releases bind the shared Chain. Self-hosted releases bind their predecessor directly. */
export const readBranchHistoryPage = Effect.fn(
  'AggregateVersionChain.readBranchHistoryPage',
)(function* (
  key: Parameters<typeof aggregateVersionChainNameUtils.makeName>[0],
  predecessorVersion: number,
  afterIndex: number,
  maxIndex: number,
) {
  if (env.ZEROSPIN_HOSTED_REGISTRATION) {
    const chain = yield* getAggregateChain({ key });
    return yield* Effect.promise(() =>
      chain.readPredecessorHistoryPage({
        aggregateVersion: key.aggregateVersion,
        afterIndex,
        maxIndex,
      }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
  }
  const predecessor = yield* getAggregateVersionChain({
    key: { ...key, aggregateVersion: predecessorVersion },
  });
  return yield* Effect.promise(() =>
    predecessor.getEvaluatedCommandPage({ afterIndex, maxIndex }),
  ).pipe(Effect.flatMap(readRpcEnvelope));
});
