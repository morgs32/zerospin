import { bindRepoNamespace } from '../makeDORepo/bindRepoNamespace.js';

import { aggregateChainNameUtils } from './aggregateChainName.js';

export const getAggregateChain = bindRepoNamespace(
  aggregateChainNameUtils,
  'AGGREGATE_CHAIN',
);
