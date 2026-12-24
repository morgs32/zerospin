import { getAgentNamespaceBindingName } from '@zerospin/core/system/ownerReleaseDeployment';
import { env } from 'cloudflare:workers';

import { bindAgentRepoNamespace } from '../ownerOperations/bindAgentRepoNamespace.js';

import { serviceAgentRepoMigratableDORepoConfig } from './serviceAgentRepoMigratableDORepoConfig.js';

export const getServiceAgentRepo = bindAgentRepoNamespace(
  serviceAgentRepoMigratableDORepoConfig.nameUtils,
  'SERVICE_AGENT_REPO',
  key =>
    env[
      getAgentNamespaceBindingName(
        'SERVICE_AGENT_REPO',
        key.serviceName,
        key.agentName,
      )
    ],
);
