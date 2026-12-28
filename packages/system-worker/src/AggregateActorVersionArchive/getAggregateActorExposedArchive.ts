import { bindRepoNamespace } from '../makeDORepo/bindRepoNamespace.js';

import { aggregateActorArchiveNameUtils } from './aggregateActorArchive.js';

export const getAggregateActorExposedArchive = bindRepoNamespace(
  aggregateActorArchiveNameUtils,
  'AGGREGATE_ACTOR_EXPOSED_ARCHIVE',
);
