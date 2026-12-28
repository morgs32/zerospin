import { bindRepoNamespace } from '../makeDORepo/bindRepoNamespace.js';

import { serviceActorCommandChainNameUtils } from './serviceActorCommandChainName.js';

export const getServiceActorCommandChain = bindRepoNamespace(
  serviceActorCommandChainNameUtils,
  'SERVICE_ACTOR_COMMAND_CHAIN',
);
