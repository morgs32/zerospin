import { getAgentNamespaceBindingName } from '@zerospin/core/system/ownerReleaseDeployment';
import { env } from 'cloudflare:workers';

import { bindRepoNamespace } from '../makeDORepo/bindRepoNamespace.js';

import { aggregateAgentNodeRepoMigratableDORepoConfig } from './aggregateAgentNodeRepoMigratableDORepoConfig.js';

export const getAggregateAgentNodeRepo = bindRepoNamespace(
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
