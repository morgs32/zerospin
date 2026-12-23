import { getAgentNamespaceBindingName } from '@zerospin/core/system/ownerReleaseDeployment';
import { env } from 'cloudflare:workers';

import type { AggregateActorVersionArchive } from '../AggregateActorVersionArchive/AggregateActorVersionArchive.js';
import { aggregateActorVersionArchiveNameUtils } from '../AggregateActorVersionArchive/aggregateActorVersionArchiveName.js';
import type { AggregateActorVersionChain } from '../AggregateActorVersionChain/AggregateActorVersionChain.js';
import { aggregateActorVersionChainNameUtils } from '../AggregateActorVersionChain/aggregateActorVersionChainName.js';
import type { AggregateActorVersionRepo } from '../AggregateActorVersionRepo/AggregateActorVersionRepo.js';
import { aggregateActorVersionRepoNameUtils } from '../AggregateActorVersionRepo/aggregateActorVersionRepoName.js';
import { aggregateAgentVersionChainNameUtils } from '../AggregateAgentVersionChain/aggregateAgentVersionChainName.js';
import { aggregateAgentVersionRepoNameUtils } from '../AggregateAgentVersionRepo/aggregateAgentVersionRepoName.js';
import type { AggregateVersionArchive } from '../AggregateVersionArchive/AggregateVersionArchive.js';
import { aggregateVersionArchiveNameUtils } from '../AggregateVersionArchive/aggregateVersionArchiveName.js';
import type { AggregateVersionChain } from '../AggregateVersionChain/AggregateVersionChain.js';
import { aggregateVersionChainNameUtils } from '../AggregateVersionChain/aggregateVersionChainName.js';
import { bindRepoNamespace } from '../makeDORepo/bindRepoNamespace.js';
import type { ServiceActorVersionArchive } from '../ServiceActorVersionArchive/ServiceActorVersionArchive.js';
import { serviceActorVersionArchiveNameUtils } from '../ServiceActorVersionArchive/serviceActorVersionArchiveName.js';
import type { ServiceActorVersionChain } from '../ServiceActorVersionChain/ServiceActorVersionChain.js';
import { serviceActorVersionChainNameUtils } from '../ServiceActorVersionChain/serviceActorVersionChainName.js';
import type { ServiceActorVersionRepo } from '../ServiceActorVersionRepo/ServiceActorVersionRepo.js';
import { serviceActorVersionRepoNameUtils } from '../ServiceActorVersionRepo/serviceActorVersionRepoName.js';
import { serviceAgentVersionChainNameUtils } from '../ServiceAgentVersionChain/serviceAgentVersionChainName.js';
import { serviceAgentVersionRepoNameUtils } from '../ServiceAgentVersionRepo/serviceAgentVersionRepoName.js';
import type { ServiceVersionArchive } from '../ServiceVersionArchive/ServiceVersionArchive.js';
import { serviceVersionArchiveNameUtils } from '../ServiceVersionArchive/serviceVersionArchiveName.js';
import type { ServiceVersionChain } from '../ServiceVersionChain/ServiceVersionChain.js';
import { serviceVersionChainNameUtils } from '../ServiceVersionChain/serviceVersionChainName.js';

import {
  bindReleaseRepoNamespace,
  ownerWorker,
  serviceWorker,
} from './bindReleaseRepoNamespace.js';

export const getAggregateVersionChain = bindReleaseRepoNamespace(
  aggregateVersionChainNameUtils,
  'AGGREGATE_VERSION_CHAIN',
  (worker, key) =>
    ({
      getEvaluatedCommand: (...args) =>
        worker.getAggregateEvaluatedCommand(key, ...args),
      getEvaluatedCommandPage: (...args) =>
        worker.getAggregateEvaluatedCommandPage(key, ...args),
      retireAgentSubscription: (...args) =>
        worker.retireAggregateAgentSubscription(key, ...args),
      enrollAgentFromImportedCheckpoint: (...args) =>
        worker.enrollAggregateAgent(key, ...args),
      getRepoTableRows: (...args) =>
        worker.getAggregateVersionChainTableRows(key, ...args),
    }) satisfies Pick<
      AggregateVersionChain,
      | 'getEvaluatedCommand'
      | 'getEvaluatedCommandPage'
      | 'retireAgentSubscription'
      | 'enrollAgentFromImportedCheckpoint'
      | 'getRepoTableRows'
    >,
  ownerWorker,
);

export const getAggregateVersionArchive = bindReleaseRepoNamespace(
  aggregateVersionArchiveNameUtils,
  'AGGREGATE_VERSION_ARCHIVE',
  (worker, key) =>
    ({
      getRepoTableRows: (...args) =>
        worker.getAggregateVersionArchiveTableRows(key, ...args),
    }) satisfies Pick<AggregateVersionArchive, 'getRepoTableRows'>,
  ownerWorker,
);

export const getAggregateActorVersionRepo = bindReleaseRepoNamespace(
  aggregateActorVersionRepoNameUtils,
  'AGGREGATE_ACTOR_VERSION_REPO',
  (worker, key) =>
    ({
      getSnapshot: (...args) => worker.getAggregateActorSnapshot(key, ...args),
      inspectPinnedReads: (...args) =>
        worker.inspectAggregateActorPinnedReads(key, ...args),
      getRepoTableRows: (...args) =>
        worker.getAggregateActorVersionRepoTableRows(key, ...args),
    }) satisfies Pick<
      AggregateActorVersionRepo,
      'getSnapshot' | 'inspectPinnedReads' | 'getRepoTableRows'
    >,
  ownerWorker,
);

export const getAggregateActorVersionChain = bindReleaseRepoNamespace(
  aggregateActorVersionChainNameUtils,
  'AGGREGATE_ACTOR_VERSION_CHAIN',
  (worker, key) =>
    ({
      getBrowserCommands: (...args) =>
        worker.getAggregateBrowserCommands(key, ...args),
      getRepoTableRows: (...args) =>
        worker.getAggregateActorVersionChainTableRows(key, ...args),
    }) satisfies Pick<
      AggregateActorVersionChain,
      'getBrowserCommands' | 'getRepoTableRows'
    >,
  ownerWorker,
);

export const getAggregateActorVersionArchive = bindReleaseRepoNamespace(
  aggregateActorVersionArchiveNameUtils,
  'AGGREGATE_ACTOR_VERSION_ARCHIVE',
  (worker, key) =>
    ({
      getRepoTableRows: (...args) =>
        worker.getAggregateActorVersionArchiveTableRows(key, ...args),
    }) satisfies Pick<AggregateActorVersionArchive, 'getRepoTableRows'>,
  ownerWorker,
);

export const getAggregateAgentVersionRepo = bindRepoNamespace(
  aggregateAgentVersionRepoNameUtils,
  'AGGREGATE_AGENT_VERSION_REPO',
  key =>
    env[
      getAgentNamespaceBindingName(
        'AGGREGATE_AGENT_VERSION_REPO',
        key.aggregateName,
        key.agentName,
      )
    ],
);

export const getAggregateAgentVersionChain = bindRepoNamespace(
  aggregateAgentVersionChainNameUtils,
  'AGGREGATE_AGENT_VERSION_CHAIN',
  key =>
    env[
      getAgentNamespaceBindingName(
        'AGGREGATE_AGENT_VERSION_CHAIN',
        key.aggregateName,
        key.agentName,
      )
    ],
);

export const getServiceVersionChain = bindReleaseRepoNamespace(
  serviceVersionChainNameUtils,
  'SERVICE_VERSION_CHAIN',
  (worker, key) =>
    ({
      getEvaluatedCommand: (...args) =>
        worker.getServiceEvaluatedCommand(key, ...args),
      getEvaluatedCommandPage: (...args) =>
        worker.getServiceEvaluatedCommandPage(key, ...args),
      retireAgentSubscription: (...args) =>
        worker.retireServiceAgentSubscription(key, ...args),
      enrollAgentFromImportedCheckpoint: (...args) =>
        worker.enrollServiceAgent(key, ...args),
      getRepoTableRows: (...args) =>
        worker.getServiceVersionChainTableRows(key, ...args),
    }) satisfies Pick<
      ServiceVersionChain,
      | 'getEvaluatedCommand'
      | 'getEvaluatedCommandPage'
      | 'retireAgentSubscription'
      | 'enrollAgentFromImportedCheckpoint'
      | 'getRepoTableRows'
    >,
  serviceWorker,
);

export const getServiceVersionArchive = bindReleaseRepoNamespace(
  serviceVersionArchiveNameUtils,
  'SERVICE_VERSION_ARCHIVE',
  (worker, key) =>
    ({
      getRepoTableRows: (...args) =>
        worker.getServiceVersionArchiveTableRows(key, ...args),
    }) satisfies Pick<ServiceVersionArchive, 'getRepoTableRows'>,
  serviceWorker,
);

export const getServiceActorVersionRepo = bindReleaseRepoNamespace(
  serviceActorVersionRepoNameUtils,
  'SERVICE_ACTOR_VERSION_REPO',
  (worker, key) =>
    ({
      getSnapshot: (...args) => worker.getServiceActorSnapshot(key, ...args),
      inspectPinnedReads: (...args) =>
        worker.inspectServiceActorPinnedReads(key, ...args),
      getRepoTableRows: (...args) =>
        worker.getServiceActorVersionRepoTableRows(key, ...args),
    }) satisfies Pick<
      ServiceActorVersionRepo,
      'getSnapshot' | 'inspectPinnedReads' | 'getRepoTableRows'
    >,
  ownerWorker,
);

export const getServiceActorVersionChain = bindReleaseRepoNamespace(
  serviceActorVersionChainNameUtils,
  'SERVICE_ACTOR_VERSION_CHAIN',
  (worker, key) =>
    ({
      getBrowserCommands: (...args) =>
        worker.getServiceBrowserCommands(key, ...args),
      getRepoTableRows: (...args) =>
        worker.getServiceActorVersionChainTableRows(key, ...args),
    }) satisfies Pick<
      ServiceActorVersionChain,
      'getBrowserCommands' | 'getRepoTableRows'
    >,
  ownerWorker,
);

export const getServiceActorVersionArchive = bindReleaseRepoNamespace(
  serviceActorVersionArchiveNameUtils,
  'SERVICE_ACTOR_VERSION_ARCHIVE',
  (worker, key) =>
    ({
      getRepoTableRows: (...args) =>
        worker.getServiceActorVersionArchiveTableRows(key, ...args),
    }) satisfies Pick<ServiceActorVersionArchive, 'getRepoTableRows'>,
  ownerWorker,
);

export const getServiceAgentVersionRepo = bindRepoNamespace(
  serviceAgentVersionRepoNameUtils,
  'SERVICE_AGENT_VERSION_REPO',
  key =>
    env[
      getAgentNamespaceBindingName(
        'SERVICE_AGENT_VERSION_REPO',
        key.serviceName,
        key.agentName,
      )
    ],
);

export const getServiceAgentVersionChain = bindRepoNamespace(
  serviceAgentVersionChainNameUtils,
  'SERVICE_AGENT_VERSION_CHAIN',
  key =>
    env[
      getAgentNamespaceBindingName(
        'SERVICE_AGENT_VERSION_CHAIN',
        key.serviceName,
        key.agentName,
      )
    ],
);

export const getLocalAggregateActorVersionRepo = bindRepoNamespace(
  aggregateActorVersionRepoNameUtils,
  'AGGREGATE_ACTOR_VERSION_REPO',
);

export const getLocalAggregateVersionArchive = bindRepoNamespace(
  aggregateVersionArchiveNameUtils,
  'AGGREGATE_VERSION_ARCHIVE',
);

export const getLocalAggregateVersionChain = bindRepoNamespace(
  aggregateVersionChainNameUtils,
  'AGGREGATE_VERSION_CHAIN',
);

export const getLocalAggregateActorVersionChain = bindRepoNamespace(
  aggregateActorVersionChainNameUtils,
  'AGGREGATE_ACTOR_VERSION_CHAIN',
);

export const getLocalServiceActorVersionRepo = bindRepoNamespace(
  serviceActorVersionRepoNameUtils,
  'SERVICE_ACTOR_VERSION_REPO',
);

export const getLocalServiceVersionArchive = bindRepoNamespace(
  serviceVersionArchiveNameUtils,
  'SERVICE_VERSION_ARCHIVE',
);

export const getLocalServiceVersionChain = bindRepoNamespace(
  serviceVersionChainNameUtils,
  'SERVICE_VERSION_CHAIN',
);

export const getLocalServiceActorVersionChain = bindRepoNamespace(
  serviceActorVersionChainNameUtils,
  'SERVICE_ACTOR_VERSION_CHAIN',
);
