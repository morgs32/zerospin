import * as Context from 'effect/Context';
import type * as Effect from 'effect/Effect';

import type { AggregateChain } from '../AggregateChain/AggregateChain.js';
import type { aggregateChainNameUtils } from '../AggregateChain/aggregateChainName.js';

/** Acquire a AggregateChain; its methods retain their RPC boundary. */
export class AggregateChains extends Context.Service<
  AggregateChains,
  {
    getRepo: (props: {
      key: Parameters<typeof aggregateChainNameUtils.makeName>[0];
    }) => Effect.Effect<
      Pick<
        AggregateChain,
        | 'admitFromAggregateChain'
        | 'admitFromServiceChain'
        | 'admitFromAggregateAgentNode'
        | 'admitExternalContinuation'
        | 'admitDirectCommand'
        | 'admitInitializationCommand'
        | 'inspectReleaseWork'
        | 'executeDirectCommand'
        | 'executeCommand'
        | 'getRepoTableRows'
        | 'executeCommandsThrough'
        | 'admitFromAggregateNode'
        | 'registerNode'
        | 'getAggregateCommand'
        | 'prepareAggregatePredecessor'
        | 'catchupAggregatePredecessor'
        | 'readAggregateBranchPage'
        | 'readPredecessorHistoryPage'
        | 'acknowledgeAggregateBranch'
        | 'readReplayPage'
        | 'subscribeReplay'
      >,
      Effect.Error<ReturnType<typeof aggregateChainNameUtils.makeName>>
    >;
  }
>()('AggregateChains') {}
