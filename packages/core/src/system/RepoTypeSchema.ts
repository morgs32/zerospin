import * as Schema from 'effect/Schema';

/** Concrete durable Repo kinds accepted by the system inspection boundary. */
export const RepoTypeSchema = Schema.Literals([
  'SystemRepo',
  'AggregateActorCommandChain',
  'AggregateActorCommandArchive',
  'ServiceActorCommandChain',
  'ServiceActorCommandArchive',
  'AggregateChain',
  'AggregateVersionRepo',
  'AggregateVersionChain',
  'AggregateActorVersionArchive',
  'AggregateVersionArchive',
  'AggregateActorVersionRepo',
  'AggregateAgentRepo',
  'ServiceChain',
  'ServiceVersionRepo',
  'ServiceVersionChain',
  'ServiceActorVersionArchive',
  'ServiceVersionArchive',
  'ServiceActorVersionRepo',
  'ServiceAgentRepo',
  'AggregateActorVersionChain',
  'ServiceActorVersionChain',
]);
