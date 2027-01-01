import * as Schema from 'effect/Schema';

import {
  ResourceChangeKeySchema,
  ResourceChangeRowSchema,
} from '../aggregateSession/AggregateResourceChangesSchema.ts';

const Index = ResourceChangeKeySchema.fields.lastIndex;
const Hash = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));

export const ServiceCheckpointViewSchema = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{192}$/u),
);

export const ServiceCheckpointSchema = Schema.Struct({
  serviceIndex: Index,
  dispositionChainHash: Hash,
});
export type IServiceCheckpoint = typeof ServiceCheckpointSchema.Type;

const Cursor = Schema.Struct({
  ...ResourceChangeKeySchema.fields,
  startedAtIndex: Schema.NullOr(Index),
  binding: Hash,
});
export type IServiceResourceCursor = typeof Cursor.Type;

export const ServiceResourceRequestSchema = Schema.Union([
  Schema.Struct({ afterIndex: Schema.Null }),
  Schema.Struct({
    afterIndex: Index,
    dispositionChainHash: Hash,
    view: ServiceCheckpointViewSchema,
  }),
  Schema.Struct({ cursor: Cursor }),
]);
export type IServiceResourceRequest = typeof ServiceResourceRequestSchema.Type;

const Rows = Schema.Array(ResourceChangeRowSchema);
export const ServiceResourcePageSchema = Schema.Union([
  Schema.Struct({
    rows: Rows,
    cursor: Cursor,
    checkpoint: Schema.Null,
    view: Schema.Null,
  }),
  Schema.Struct({
    rows: Rows,
    cursor: Schema.Null,
    checkpoint: ServiceCheckpointSchema,
    view: ServiceCheckpointViewSchema,
  }),
]);
export type IServiceResourcePage = typeof ServiceResourcePageSchema.Type;
