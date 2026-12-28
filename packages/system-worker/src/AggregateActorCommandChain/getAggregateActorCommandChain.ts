import { bindRepoNamespace } from '../makeDORepo/bindRepoNamespace.js';

import { aggregateActorCommandChainNameUtils } from './aggregateActorCommandChainName.js';

export const getAggregateActorCommandChain = bindRepoNamespace(
  aggregateActorCommandChainNameUtils,
  'AGGREGATE_ACTOR_COMMAND_CHAIN',
);
