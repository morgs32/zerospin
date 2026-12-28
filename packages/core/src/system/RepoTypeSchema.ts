import * as Schema from 'effect/Schema';

/** Concrete durable Repo kinds accepted by the system inspection boundary. */
export const RepoTypeSchema = Schema.Literals([
  'SystemRepo',
  'AggregateActorChain',
  'AggregateActorCommandArchive',
  'AggregateActorExposedArchive',
  'ServiceActorChain',
  'ServiceActorCommandArchive',
  'ServiceActorExposedArchive',
  'AggregateChain',
  'AggregateVersionRepo',
  'AggregateVersionChain',
  'AggregateVersionArchive',
  'AggregateActorVersionRepo',
  'AggregateAgentRepo',
  'ServiceChain',
  'ServiceVersionRepo',
  'ServiceVersionChain',
  'ServiceVersionArchive',
  'ServiceActorVersionRepo',
  'ServiceAgentRepo',
]);
