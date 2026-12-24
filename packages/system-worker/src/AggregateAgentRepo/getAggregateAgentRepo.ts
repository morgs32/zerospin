import { getAgentNamespaceBindingName } from '@zerospin/core/system/ownerReleaseDeployment';
import { env } from 'cloudflare:workers';

import { bindAgentRepoNamespace } from '../ownerOperations/bindAgentRepoNamespace.js';

import { aggregateAgentRepoMigratableDORepoConfig } from './aggregateAgentRepoMigratableDORepoConfig.js';

export const getAggregateAgentRepo = bindAgentRepoNamespace(
  aggregateAgentRepoMigratableDORepoConfig.nameUtils,
  'AGGREGATE_AGENT_REPO',
  key =>
    env[
      getAgentNamespaceBindingName(
        'AGGREGATE_AGENT_REPO',
        key.aggregateName,
        key.agentName,
      )
    ],
);
