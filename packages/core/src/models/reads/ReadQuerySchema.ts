import * as Schema from 'effect/Schema';

import { ModelSpecSchema } from '../ModelSpecSchema.ts';

/** The request binds each model traversed by the read to its portable declaration. */
export const ReadQuerySchema = Schema.Struct({
  modelName: Schema.NonEmptyString,
  aggregateSource: Schema.optionalKey(Schema.Literal(true)),
  mode: Schema.Literals(['first', 'many']),
  config: Schema.Record(Schema.String, Schema.Unknown),
  models: Schema.Record(Schema.String, ModelSpecSchema),
});
export type IReadQuery = typeof ReadQuerySchema.Type;

export const ReadQueryResultSchema = Schema.Struct({
  rows: Schema.mutable(
    Schema.Array(Schema.mutable(Schema.Array(Schema.Unknown))),
  ),
  compilerVersion: Schema.String,
  layout: Schema.Array(Schema.Json),
});
export type IReadQueryResult = typeof ReadQueryResultSchema.Type;
