import { getAgentNamespaceBindingName } from '@zerospin/core/system/ownerReleaseDeployment';
import { env } from 'cloudflare:workers';

import { bindAgentRepoNamespace } from '../ownerOperations/bindAgentRepoNamespace.js';

import { aggregateAgentNodeRepoMigratableDORepoConfig } from './aggregateAgentNodeRepoMigratableDORepoConfig.js';

export const getAggregateAgentNodeRepo = bindAgentRepoNamespace(
  aggregateAgentNodeRepoMigratableDORepoConfig.nameUtils,
  'AGGREGATE_AGENT_NODE_REPO',
  key =>
    env[
      getAgentNamespaceBindingName(
        'AGGREGATE_AGENT_NODE_REPO',
        key.aggregateName,
        key.agentName,
      )
    ],
);
