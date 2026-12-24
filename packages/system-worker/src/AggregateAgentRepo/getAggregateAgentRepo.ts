import { getAgentNamespaceBindingName } from '@zerospin/core/system/ownerReleaseDeployment';
import { env } from 'cloudflare:workers';

import { bindRepoNamespace } from '../makeDORepo/bindRepoNamespace.js';

import { aggregateAgentRepoMigratableDORepoConfig } from './aggregateAgentRepoMigratableDORepoConfig.js';

export const getAggregateAgentRepo = bindRepoNamespace(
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
