import type { AggregateActorVersionRepo } from '../../AggregateActorVersionRepo/AggregateActorVersionRepo.js';
import type { AggregateChain } from '../../AggregateChain/AggregateChain.js';
import type { AggregateVersionArchive } from '../../AggregateVersionArchive/AggregateVersionArchive.js';
import type { AggregateVersionChain } from '../../AggregateVersionChain/AggregateVersionChain.js';
import type { IAggregateVersionRepo } from '../../AggregateVersionRepo/types.js';
import type { ServiceActorVersionRepo } from '../../ServiceActorVersionRepo/ServiceActorVersionRepo.js';
import type { ServiceChain } from '../../ServiceChain/ServiceChain.js';
import type { ServiceVersionArchive } from '../../ServiceVersionArchive/ServiceVersionArchive.js';
import type { ServiceVersionChain } from '../../ServiceVersionChain/ServiceVersionChain.js';
import type { IServiceVersionRepo } from '../../ServiceVersionRepo/types.js';
import type { SystemRepo } from '../SystemRepo.js';

/** Namespace names stay explicit so deriving the base never inspects its subclasses. */
declare global {
  namespace Cloudflare {
    interface Env {}
    interface IDORepoNamespaces {
      SYSTEM_REPO: {
        idFromName(name: string): DurableObjectId;
        getByName(
          name: string,
          options?: DurableObjectNamespaceGetDurableObjectOptions,
        ): Pick<
          SystemRepo,
          | 'fetch'
          | 'hostedDeployment'
          | 'initialize'
          | 'preflightDeployment'
          | 'registerSystemSpec'
          | 'acceptServiceBuild'
          | 'readAcceptedServiceBuild'
          | 'startServiceExecution'
          | 'getServiceExecutionBuild'
          | 'getExecutingWorkerVersion'
          | 'hasAcceptedSystemSpec'
          | 'getAcceptedSystemSpec'
          | 'commitScheduledAdmission'
          | 'getExecutableOwnerSpec'
          | 'getSystemWorkerStorageLayout'
          | 'createSessionWebSocketTicket'
          | 'registerHostedRepo'
          | 'getHostedSystemSpec'
          | 'registerRepo'
          | 'registerReleaseUse'
          | 'registerChainDrain'
          | 'releaseReleaseUse'
          | 'reconcileReleaseUse'
          | 'retireReleases'
          | 'registerAggregate'
          | 'getAggregateIds'
          | 'hasAggregate'
          | 'getRepoRegistrations'
          | 'getRepoTableRows'
        >;
      };
      AGGREGATE_VERSION_REPO: DurableObjectNamespace<
        Rpc.DurableObjectBranded & IAggregateVersionRepo
      >;
      AGGREGATE_VERSION_CHAIN: DurableObjectNamespace<
        Rpc.DurableObjectBranded & AggregateVersionChain
      >;
      AGGREGATE_VERSION_ARCHIVE: DurableObjectNamespace<
        Rpc.DurableObjectBranded & AggregateVersionArchive
      >;
      AGGREGATE_ACTOR_VERSION_REPO: DurableObjectNamespace<
        Rpc.DurableObjectBranded & AggregateActorVersionRepo
      >;
      SERVICE_VERSION_CHAIN: DurableObjectNamespace<
        Rpc.DurableObjectBranded & ServiceVersionChain
      >;
      SERVICE_VERSION_ARCHIVE: DurableObjectNamespace<
        Rpc.DurableObjectBranded & ServiceVersionArchive
      >;
      SERVICE_ACTOR_VERSION_REPO: DurableObjectNamespace<
        Rpc.DurableObjectBranded & ServiceActorVersionRepo
      >;
      SERVICE_VERSION_REPO: DurableObjectNamespace<
        Rpc.DurableObjectBranded & IServiceVersionRepo
      >;
      AGGREGATE_CHAIN: DurableObjectNamespace<
        Rpc.DurableObjectBranded & AggregateChain
      >;
      SERVICE_CHAIN: DurableObjectNamespace<
        Rpc.DurableObjectBranded & ServiceChain
      >;
    }
  }
}
