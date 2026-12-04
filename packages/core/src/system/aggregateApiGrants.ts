import * as Schema from 'effect/Schema';

import { VersionSchema } from '../declaration/VersionSchema.ts';

/** Methods a backend may read on one exact Aggregate release. */
export const AggregateApiGrantSchema = Schema.Struct({
  aggregateName: Schema.NonEmptyString,
  aggregateVersion: VersionSchema,
  methods: Schema.NonEmptyArray(Schema.NonEmptyString),
});
export type IAggregateApiGrant = typeof AggregateApiGrantSchema.Type;
