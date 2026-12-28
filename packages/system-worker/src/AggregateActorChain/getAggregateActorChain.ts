import { bindRepoNamespace } from '../makeDORepo/bindRepoNamespace.js';

import { aggregateActorChainNameUtils } from './aggregateActorChainName.js';

export const getAggregateActorChain = bindRepoNamespace(
  aggregateActorChainNameUtils,
  'AGGREGATE_ACTOR_CHAIN',
);
