import * as Schema from 'effect/Schema';

import { ActorDeltaSchema } from '../models/ActorDeltaSchema.ts';

const Index = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
);
const Hash = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));

export const AggregateCheckpointViewSchema = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{128}$/u),
);

export const AggregateCheckpointSchema = Schema.Struct({
  aggregateIndex: Index,
  dispositionChainHash: Hash,
});
export type IAggregateCheckpoint = typeof AggregateCheckpointSchema.Type;

export const AggregateResourceRangeSchema = Schema.Struct({
  from: AggregateCheckpointSchema,
  through: AggregateCheckpointSchema,
  delta: ActorDeltaSchema,
}).check(
  Schema.makeFilter(
    range => range.through.aggregateIndex > range.from.aggregateIndex,
  ),
);
export type IAggregateResourceRange = typeof AggregateResourceRangeSchema.Type;

export const ResourceChangeKeySchema = Schema.Struct({
  lastIndex: Index,
  modelName: Schema.NonEmptyString,
  resourceId: Schema.NonEmptyString,
});

export const ResourceChangeRowSchema = Schema.Union([
  Schema.Struct({
    ...ResourceChangeKeySchema.fields,
    deleted: Schema.Literal(true),
    resource: Schema.Null,
  }),
  Schema.Struct({
    ...ResourceChangeKeySchema.fields,
    deleted: Schema.Literal(false),
    resource: Schema.String,
  }),
]);

const Cursor = Schema.Struct({
  ...ResourceChangeKeySchema.fields,
  startedAtIndex: Schema.NullOr(Index),
  binding: Hash,
});
export type IAggregateResourceCursor = typeof Cursor.Type;

export const AggregateResourceRequestSchema = Schema.Union([
  Schema.Struct({ afterIndex: Schema.Null }),
  Schema.Struct({
    afterIndex: Index,
    dispositionChainHash: Hash,
    view: Schema.Union([Hash, AggregateCheckpointViewSchema]),
  }),
  Schema.Struct({ cursor: Cursor }),
]);
export type IAggregateResourceRequest =
  typeof AggregateResourceRequestSchema.Type;

const Rows = Schema.Array(ResourceChangeRowSchema);
export const AggregateResourcePageSchema = Schema.Union([
  Schema.Struct({
    rows: Rows,
    cursor: Cursor,
    checkpoint: Schema.Null,
    view: Schema.Null,
  }),
  Schema.Struct({
    rows: Rows,
    cursor: Schema.Null,
    checkpoint: AggregateCheckpointSchema,
    view: AggregateCheckpointViewSchema,
  }),
]);
export type IAggregateResourcePage = typeof AggregateResourcePageSchema.Type;
