import * as Context from 'effect/Context';
import type * as Effect from 'effect/Effect';

import type { AggregateActorVersionChain } from '../AggregateActorVersionChain/AggregateActorVersionChain.js';

/** Acquire a AggregateActorVersionChain; its methods retain their RPC boundary. */
export class AggregateActorVersionChains extends Context.Service<
  AggregateActorVersionChains,
  {
    getRepo: (
      props: Parameters<typeof AggregateActorVersionChain.getRepo>[0],
    ) => Effect.Effect<
      Pick<
        AggregateActorVersionChain,
        'getRepoTableRows' | 'getBrowserCommands'
      >,
      Effect.Error<ReturnType<typeof AggregateActorVersionChain.getRepo>>
    >;
  }
>()('AggregateActorVersionChains') {}
