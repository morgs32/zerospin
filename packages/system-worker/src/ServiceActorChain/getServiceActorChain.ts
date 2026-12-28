import { bindRepoNamespace } from '../makeDORepo/bindRepoNamespace.js';

import { serviceActorChainNameUtils } from './serviceActorChainName.js';

export const getServiceActorChain = bindRepoNamespace(
  serviceActorChainNameUtils,
  'SERVICE_ACTOR_CHAIN',
);
