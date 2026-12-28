import type {
  IAggregateAgentRepoRpc,
  IServiceAgentRepoRpc,
} from '../../agentRepo/agentRepoBindings.js';
import type { AggregateActorChain } from '../../AggregateActorChain/AggregateActorChain.js';
import type { AggregateActorCommandArchive } from '../../AggregateActorCommandArchive/AggregateActorCommandArchive.js';
import type { AggregateActorExposedArchive } from '../../AggregateActorVersionArchive/AggregateActorExposedArchive.js';
import type { AggregateActorVersionArchive } from '../../AggregateActorVersionArchive/AggregateActorVersionArchive.js';
import type { AggregateActorVersionChain } from '../../AggregateActorVersionChain/AggregateActorVersionChain.js';
import type { AggregateActorVersionRepo } from '../../AggregateActorVersionRepo/AggregateActorVersionRepo.js';
import type { AggregateChain } from '../../AggregateChain/AggregateChain.js';
import type { AggregateVersionArchive } from '../../AggregateVersionArchive/AggregateVersionArchive.js';
import type { AggregateVersionChain } from '../../AggregateVersionChain/AggregateVersionChain.js';
import type { IAggregateVersionRepo } from '../../AggregateVersionRepo/types.js';
import type { ServiceActorChain } from '../../ServiceActorChain/ServiceActorChain.js';
import type { ServiceActorCommandArchive } from '../../ServiceActorCommandArchive/ServiceActorCommandArchive.js';
import type { ServiceActorExposedArchive } from '../../ServiceActorVersionArchive/ServiceActorExposedArchive.js';
import type { ServiceActorVersionArchive } from '../../ServiceActorVersionArchive/ServiceActorVersionArchive.js';
import type { ServiceActorVersionChain } from '../../ServiceActorVersionChain/ServiceActorVersionChain.js';
import type { ServiceActorVersionRepo } from '../../ServiceActorVersionRepo/ServiceActorVersionRepo.js';
import type { ServiceChain } from '../../ServiceChain/ServiceChain.js';
import type { ServiceVersionArchive } from '../../ServiceVersionArchive/ServiceVersionArchive.js';
import type { ServiceVersionChain } from '../../ServiceVersionChain/ServiceVersionChain.js';
import type { IServiceVersionRepo } from '../../ServiceVersionRepo/types.js';
import type { SystemRepo } from '../SystemRepo.js';

/** Namespace names stay explicit so deriving the base never inspects its subclasses. */
declare global {
  namespace Cloudflare {
    interface Env {
      [name: `AGGREGATE_AGENT_REPO__${string}`]:
        | IDORepoNamespaces['AGGREGATE_AGENT_REPO']
        | undefined;
      [name: `SERVICE_AGENT_REPO__${string}`]:
        | IDORepoNamespaces['SERVICE_AGENT_REPO']
        | undefined;
    }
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
          | 'getExecutableOwnerSpec'
          | 'getSystemWorkerStorageLayout'
          | 'getAggregateAgentInstallationsForStartup'
          | 'getSelectedAggregateAgentInstallations'
          | 'getSelectedServiceAgentInstallations'
          | 'createSessionWebSocketTicket'
          | 'registerHostedRepo'
          | 'getHostedSystemSpec'
          | 'registerRepo'
          | 'registerReleaseUse'
          | 'releaseReleaseUse'
          | 'reconcileReleaseUse'
          | 'retireRelease'
          | 'registerAggregate'
          | 'recordFailedAggregateAgentInstallation'
          | 'getAggregateIds'
          | 'hasAggregate'
          | 'getRepoRegistrations'
          | 'getRepoTableRows'
        >;
      };
      AGGREGATE_AGENT_REPO: DurableObjectNamespace<
        Rpc.DurableObjectBranded & IAggregateAgentRepoRpc
      >;
      SERVICE_AGENT_REPO: DurableObjectNamespace<
        Rpc.DurableObjectBranded & IServiceAgentRepoRpc
      >;
      AGGREGATE_VERSION_REPO: DurableObjectNamespace<
        Rpc.DurableObjectBranded & IAggregateVersionRepo
      >;
      AGGREGATE_VERSION_CHAIN: DurableObjectNamespace<
        Rpc.DurableObjectBranded & AggregateVersionChain
      >;
      AGGREGATE_ACTOR_VERSION_ARCHIVE: DurableObjectNamespace<
        Rpc.DurableObjectBranded & AggregateActorVersionArchive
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
      SERVICE_ACTOR_VERSION_ARCHIVE: DurableObjectNamespace<
        Rpc.DurableObjectBranded & ServiceActorVersionArchive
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
      AGGREGATE_ACTOR_CHAIN: DurableObjectNamespace<
        Rpc.DurableObjectBranded & AggregateActorChain
      >;
      AGGREGATE_ACTOR_COMMAND_ARCHIVE: DurableObjectNamespace<
        Rpc.DurableObjectBranded & AggregateActorCommandArchive
      >;
      AGGREGATE_ACTOR_EXPOSED_ARCHIVE: DurableObjectNamespace<
        Rpc.DurableObjectBranded & AggregateActorExposedArchive
      >;
      SERVICE_ACTOR_CHAIN: DurableObjectNamespace<
        Rpc.DurableObjectBranded & ServiceActorChain
      >;
      SERVICE_ACTOR_COMMAND_ARCHIVE: DurableObjectNamespace<
        Rpc.DurableObjectBranded & ServiceActorCommandArchive
      >;
      SERVICE_ACTOR_EXPOSED_ARCHIVE: DurableObjectNamespace<
        Rpc.DurableObjectBranded & ServiceActorExposedArchive
      >;
      AGGREGATE_CHAIN: DurableObjectNamespace<
        Rpc.DurableObjectBranded & AggregateChain
      >;
      AGGREGATE_ACTOR_VERSION_CHAIN: DurableObjectNamespace<
        Rpc.DurableObjectBranded & AggregateActorVersionChain
      >;
      SERVICE_CHAIN: DurableObjectNamespace<
        Rpc.DurableObjectBranded & ServiceChain
      >;
      SERVICE_ACTOR_VERSION_CHAIN: DurableObjectNamespace<
        Rpc.DurableObjectBranded & ServiceActorVersionChain
      >;
    }
  }
}
