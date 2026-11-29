import { getAgentNamespaceBindingName } from '@zerospin/core/system/ownerReleaseDeployment';
import { env } from 'cloudflare:workers';

import { bindRepoNamespace } from '../makeDORepo/bindRepoNamespace.js';

import { serviceAgentNodeRepoMigratableDORepoConfig } from './serviceAgentNodeRepoMigratableDORepoConfig.js';

export const getServiceAgentNodeRepo = bindRepoNamespace(
  serviceAgentNodeRepoMigratableDORepoConfig.nameUtils,
  'SERVICE_AGENT_NODE_REPO',
  key =>
    env[
      getAgentNamespaceBindingName(
        'SERVICE_AGENT_NODE_REPO',
        key.serviceName,
        key.agentName,
      )
    ],
);
