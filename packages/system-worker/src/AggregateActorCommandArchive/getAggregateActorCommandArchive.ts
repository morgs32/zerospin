import { bindRepoNamespace } from '../makeDORepo/bindRepoNamespace.js';

import { aggregateActorCommandArchiveNameUtils } from './aggregateActorCommandArchiveName.js';

export const getAggregateActorCommandArchive = bindRepoNamespace(
  aggregateActorCommandArchiveNameUtils,
  'AGGREGATE_ACTOR_COMMAND_ARCHIVE',
);
