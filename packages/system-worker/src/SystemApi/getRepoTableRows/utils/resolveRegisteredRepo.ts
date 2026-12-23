import type { IRepoType, ISystemId } from '@zerospin/core/system/types';
import { makeFn } from '@zerospin/logger';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import { aggregateActorVersionArchiveNameUtils } from '../../../AggregateActorVersionArchive/aggregateActorVersionArchiveName.js';
import { aggregateActorVersionChainNameUtils } from '../../../AggregateActorVersionChain/aggregateActorVersionChainName.js';
import { aggregateActorVersionRepoNameUtils } from '../../../AggregateActorVersionRepo/aggregateActorVersionRepoName.js';
import { aggregateAgentNodeRepoMigratableDORepoConfig } from '../../../AggregateAgentNodeRepo/aggregateAgentNodeRepoMigratableDORepoConfig.js';
import { aggregateAgentVersionChainNameUtils } from '../../../AggregateAgentVersionChain/aggregateAgentVersionChainName.js';
import { aggregateAgentVersionRepoNameUtils } from '../../../AggregateAgentVersionRepo/aggregateAgentVersionRepoName.js';
import { aggregateChainNameUtils } from '../../../AggregateChain/aggregateChainName.js';
import { aggregateVersionArchiveNameUtils } from '../../../AggregateVersionArchive/aggregateVersionArchiveName.js';
import { aggregateVersionChainNameUtils } from '../../../AggregateVersionChain/aggregateVersionChainName.js';
import { aggregateVersionRepoNameUtils } from '../../../AggregateVersionRepo/aggregateVersionRepoName.js';
import type { IRepoNameUtils } from '../../../makeDORepo/makeRepoNameUtils.js';
import type {
  IAgentNamespace,
  IAgentNodeAddress,
} from '../../../projection/hostedAgentOperations.js';
import { AggregateActorVersionArchives } from '../../../repoServices/AggregateActorVersionArchives.js';
import { AggregateActorVersionChains } from '../../../repoServices/AggregateActorVersionChains.js';
import { AggregateActorVersionRepos } from '../../../repoServices/AggregateActorVersionRepos.js';
import { AggregateAgentNodeRepos } from '../../../repoServices/AggregateAgentNodeRepos.js';
import { AggregateAgentVersionChains } from '../../../repoServices/AggregateAgentVersionChains.js';
import { AggregateAgentVersionRepos } from '../../../repoServices/AggregateAgentVersionRepos.js';
import { AggregateChains } from '../../../repoServices/AggregateChains.js';
import { AggregateVersionArchives } from '../../../repoServices/AggregateVersionArchives.js';
import { AggregateVersionChains } from '../../../repoServices/AggregateVersionChains.js';
import { AggregateVersionRepos } from '../../../repoServices/AggregateVersionRepos.js';
import { ServiceActorVersionArchives } from '../../../repoServices/ServiceActorVersionArchives.js';
import { ServiceActorVersionChains } from '../../../repoServices/ServiceActorVersionChains.js';
import { ServiceActorVersionRepos } from '../../../repoServices/ServiceActorVersionRepos.js';
import { ServiceAgentNodeRepos } from '../../../repoServices/ServiceAgentNodeRepos.js';
import { ServiceAgentVersionChains } from '../../../repoServices/ServiceAgentVersionChains.js';
import { ServiceAgentVersionRepos } from '../../../repoServices/ServiceAgentVersionRepos.js';
import { ServiceChains } from '../../../repoServices/ServiceChains.js';
import { ServiceVersionArchives } from '../../../repoServices/ServiceVersionArchives.js';
import { ServiceVersionChains } from '../../../repoServices/ServiceVersionChains.js';
import { ServiceVersionRepos } from '../../../repoServices/ServiceVersionRepos.js';
import { serviceActorVersionArchiveNameUtils } from '../../../ServiceActorVersionArchive/serviceActorVersionArchiveName.js';
import { serviceActorVersionChainNameUtils } from '../../../ServiceActorVersionChain/serviceActorVersionChainName.js';
import { serviceActorVersionRepoNameUtils } from '../../../ServiceActorVersionRepo/serviceActorVersionRepoName.js';
import { serviceAgentNodeRepoMigratableDORepoConfig } from '../../../ServiceAgentNodeRepo/serviceAgentNodeRepoMigratableDORepoConfig.js';
import { serviceAgentVersionChainNameUtils } from '../../../ServiceAgentVersionChain/serviceAgentVersionChainName.js';
import { serviceAgentVersionRepoNameUtils } from '../../../ServiceAgentVersionRepo/serviceAgentVersionRepoName.js';
import { serviceChainNameUtils } from '../../../ServiceChain/serviceChainName.js';
import { serviceVersionArchiveNameUtils } from '../../../ServiceVersionArchive/serviceVersionArchiveName.js';
import { serviceVersionChainNameUtils } from '../../../ServiceVersionChain/serviceVersionChainName.js';
import { serviceVersionRepoNameUtils } from '../../../ServiceVersionRepo/serviceVersionRepoName.js';
import type { SystemRepo } from '../../../SystemRepo/SystemRepo.js';

/** Resolve one already registered Repo using its concrete address codec and capability-owned system ID. */
export const resolveRegisteredRepo = makeFn('SystemApi.resolveRegisteredRepo')(
  function* (props: {
    repoType: IRepoType;
    repoName: string;
    systemId: ISystemId;
    systemRepo: Pick<SystemRepo, 'getRepoTableRows'>;
  }) {
    const { repoType, repoName, systemId, systemRepo } = props;
    const agentTableReader = <K extends IAgentNodeAddress, E>(
      namespace: IAgentNamespace,
      names: IRepoNameUtils<K>,
      repos: {
        getRepo(props: {
          key: K;
        }): Effect.Effect<Pick<SystemRepo, 'getRepoTableRows'>, E>;
      },
    ) =>
      Effect.gen(function* () {
        const key = { ...(yield* names.parseName(repoName)), systemId };
        const routing = env.ZEROSPIN_HOSTED_INSTANCE_ROUTING;
        if (!routing) return yield* repos.getRepo({ key });
        const name = yield* names.makeName(key);
        return {
          getRepoTableRows: (input: { tableName: string }) =>
            routing.getAgentRepoTableRows(key, namespace, name, input),
        };
      });
    switch (repoType) {
      case 'SystemRepo':
        return systemRepo;
      case 'AggregateAgentNodeRepo':
        return yield* agentTableReader(
          'AGGREGATE_AGENT_NODE_REPO',
          aggregateAgentNodeRepoMigratableDORepoConfig.nameUtils,
          yield* AggregateAgentNodeRepos,
        );
      case 'ServiceAgentNodeRepo':
        return yield* agentTableReader(
          'SERVICE_AGENT_NODE_REPO',
          serviceAgentNodeRepoMigratableDORepoConfig.nameUtils,
          yield* ServiceAgentNodeRepos,
        );
      case 'AggregateChain':
        return yield* (yield* AggregateChains).getRepo({
          key: {
            ...(yield* aggregateChainNameUtils.parseName(repoName)),
            systemId,
          },
        });
      case 'AggregateVersionRepo':
        return yield* (yield* AggregateVersionRepos).getRepo({
          key: {
            ...(yield* aggregateVersionRepoNameUtils.parseName(repoName)),
            systemId,
          },
        });
      case 'AggregateVersionChain':
        return yield* (yield* AggregateVersionChains).getRepo({
          key: {
            ...(yield* aggregateVersionChainNameUtils.parseName(repoName)),
            systemId,
          },
        });
      case 'AggregateActorVersionArchive':
        return yield* (yield* AggregateActorVersionArchives).getRepo({
          key: {
            ...(yield* aggregateActorVersionArchiveNameUtils.parseName(
              repoName,
            )),
            systemId,
          },
        });
      case 'AggregateVersionArchive':
        return yield* (yield* AggregateVersionArchives).getRepo({
          key: {
            ...(yield* aggregateVersionArchiveNameUtils.parseName(repoName)),
            systemId,
          },
        });
      case 'AggregateActorVersionRepo':
        return yield* (yield* AggregateActorVersionRepos).getRepo({
          key: {
            ...(yield* aggregateActorVersionRepoNameUtils.parseName(repoName)),
            systemId,
          },
        });
      case 'AggregateAgentVersionRepo':
        return yield* agentTableReader(
          'AGGREGATE_AGENT_VERSION_REPO',
          aggregateAgentVersionRepoNameUtils,
          yield* AggregateAgentVersionRepos,
        );
      case 'ServiceAgentVersionRepo':
        return yield* agentTableReader(
          'SERVICE_AGENT_VERSION_REPO',
          serviceAgentVersionRepoNameUtils,
          yield* ServiceAgentVersionRepos,
        );
      case 'ServiceAgentVersionChain':
        return yield* agentTableReader(
          'SERVICE_AGENT_VERSION_CHAIN',
          serviceAgentVersionChainNameUtils,
          yield* ServiceAgentVersionChains,
        );
      case 'ServiceChain':
        return yield* (yield* ServiceChains).getRepo({
          key: {
            ...(yield* serviceChainNameUtils.parseName(repoName)),
            systemId,
          },
        });
      case 'ServiceVersionChain':
        return yield* (yield* ServiceVersionChains).getRepo({
          key: {
            ...(yield* serviceVersionChainNameUtils.parseName(repoName)),
            systemId,
          },
        });
      case 'ServiceActorVersionArchive':
        return yield* (yield* ServiceActorVersionArchives).getRepo({
          key: {
            ...(yield* serviceActorVersionArchiveNameUtils.parseName(repoName)),
            systemId,
          },
        });
      case 'ServiceVersionArchive':
        return yield* (yield* ServiceVersionArchives).getRepo({
          key: {
            ...(yield* serviceVersionArchiveNameUtils.parseName(repoName)),
            systemId,
          },
        });
      case 'ServiceActorVersionRepo':
        return yield* (yield* ServiceActorVersionRepos).getRepo({
          key: {
            ...(yield* serviceActorVersionRepoNameUtils.parseName(repoName)),
            systemId,
          },
        });
      case 'ServiceVersionRepo':
        return yield* (yield* ServiceVersionRepos).getRepo({
          key: {
            ...(yield* serviceVersionRepoNameUtils.parseName(repoName)),
            systemId,
          },
        });
      case 'AggregateActorVersionChain':
        return yield* (yield* AggregateActorVersionChains).getRepo({
          key: {
            ...(yield* aggregateActorVersionChainNameUtils.parseName(repoName)),
            systemId,
          },
        });
      case 'AggregateAgentVersionChain':
        return yield* agentTableReader(
          'AGGREGATE_AGENT_VERSION_CHAIN',
          aggregateAgentVersionChainNameUtils,
          yield* AggregateAgentVersionChains,
        );
      case 'ServiceActorVersionChain':
        return yield* (yield* ServiceActorVersionChains).getRepo({
          key: {
            ...(yield* serviceActorVersionChainNameUtils.parseName(repoName)),
            systemId,
          },
        });
      default:
        return yield* Effect.die(
          new Error(
            `Unexpected registered Repo kind: ${repoType satisfies never}`,
          ),
        );
    }
  },
);
