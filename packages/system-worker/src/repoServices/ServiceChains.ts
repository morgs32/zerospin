import * as Context from 'effect/Context';
import type * as Effect from 'effect/Effect';

import type { ServiceChain } from '../ServiceChain/ServiceChain.js';

/** Acquire a ServiceChain; its methods retain their RPC boundary. */
export class ServiceChains extends Context.Service<
  ServiceChains,
  {
    getRepo: (
      props: Parameters<typeof ServiceChain.getRepo>[0],
    ) => Effect.Effect<
      Pick<
        ServiceChain,
        | 'admitExternalContinuation'
        | 'admitDirectCommand'
        | 'admitInitializationCommand'
        | 'executeDirectCommand'
        | 'executeCommand'
        | 'admitFromAggregateChain'
        | 'admitFromServiceChain'
        | 'admitFromServiceAgentNode'
        | 'inspectReleaseWork'
        | 'getRepoTableRows'
        | 'awaitStartup'
        | 'executeCommandsThrough'
        | 'admitFromServiceNode'
        | 'registerNode'
        | 'getServiceCommand'
        | 'prepareServiceReplayInput'
        | 'beginServiceBranch'
        | 'acknowledgeServiceBranch'
        | 'readServiceBranchPage'
        | 'readReplayPage'
        | 'subscribeReplay'
      >,
      Effect.Error<ReturnType<typeof ServiceChain.getRepo>>
    >;
  }
>()('ServiceChains') {}
