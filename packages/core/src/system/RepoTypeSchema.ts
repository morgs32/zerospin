import * as Schema from 'effect/Schema';

/** Concrete durable Repo kinds accepted by the system inspection boundary. */
export const RepoTypeSchema = Schema.Literals([
  'SystemRepo',
  'ServiceActorChain',
  'ServiceActorExposedArchive',
  'AggregateChain',
  'AggregateVersionRepo',
  'AggregateVersionChain',
  'AggregateVersionArchive',
  'AggregateActorVersionRepo',
  'ServiceChain',
  'ServiceVersionRepo',
  'ServiceVersionChain',
  'ServiceVersionArchive',
  'ServiceActorVersionRepo',
]);
