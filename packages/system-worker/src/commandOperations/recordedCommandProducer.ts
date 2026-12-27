import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { makeTable, primitives } from '@zerospin/shapes';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

const sourceIndex = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThan(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
);
const operationIndex = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
);
export const deliveryPositionSchema = Schema.Struct({
  sourceIndex,
  operationIndex,
});
export type IRecordedPosition = typeof deliveryPositionSchema.Type;
const AggregateProducerSchema = Schema.Struct({
  systemId: Schema.NonEmptyString,
  aggregateName: Schema.NonEmptyString,
  aggregateId: Schema.NonEmptyString,
});
const SelectionProducerSchema = Schema.Struct({
  ...AggregateProducerSchema.fields,
  aggregateVersion: VersionSchema,
  actorName: Schema.NonEmptyString,
  actorVersion: VersionSchema,
  modelName: Schema.NonEmptyString,
});

// Each projection advances independently of authored operations at the same index.
export const selectionProducer = {
  schema: SelectionProducerSchema,
  address: (source: typeof SelectionProducerSchema.Type) =>
    JSON.stringify([
      source.systemId,
      source.aggregateName,
      source.aggregateId,
      source.aggregateVersion,
      source.actorName,
      source.actorVersion,
      source.modelName,
    ]),
};

const ServiceProducerSchema = Schema.Struct({
  systemId: Schema.NonEmptyString,
  serviceName: Schema.NonEmptyString,
});

export const aggregateCommandProducer = {
  schema: AggregateProducerSchema,
  address: (source: typeof AggregateProducerSchema.Type) =>
    JSON.stringify([source.systemId, source.aggregateName, source.aggregateId]),
};

export const serviceCommandProducer = {
  schema: ServiceProducerSchema,
  address: (source: typeof ServiceProducerSchema.Type) =>
    JSON.stringify([source.systemId, source.serviceName]),
};

export const recordedCommandProducerDbConfig = makeDbConfig({
  tables: {
    recordedCommandCheckpoints: makeTable({
      name: 'recordedCommandCheckpoints',
      shape: {
        source: primitives.text({ primaryKey: true }),
        sourceIndex: primitives.integer(),
        operationIndex: primitives.integer(),
        destinationIndex: primitives.integer(),
      },
    }),
  },
});
const table = recordedCommandProducerDbConfig.schema.recordedCommandCheckpoints;

/** Gaps are legal. Only the latest position proves an assignment. */
export function readRecordedPosition(
  db: Pick<ITx, 'select'>,
  source: string,
  position: IRecordedPosition,
) {
  const { sourceIndex, operationIndex, destinationIndex } = table;
  const checkpoint = db
    .select({ sourceIndex, operationIndex, destinationIndex })
    .from(table)
    .where(eq(table.source, source))
    .get();
  if (!checkpoint) return undefined;
  const order =
    position.sourceIndex - checkpoint.sourceIndex ||
    position.operationIndex - checkpoint.operationIndex;
  if (order > 0) return undefined;
  if (order < 0) {
    return Effect.fail(makeZerospinError('recorded-command-position-stale'));
  }
  return Effect.succeed({
    destinationIndex: checkpoint.destinationIndex,
    id: null,
  });
}

export function writeRecordedPosition(
  tx: ITx,
  source: string,
  position: IRecordedPosition,
  destinationIndex: number,
) {
  tx.insert(table)
    .values({ source, ...position, destinationIndex })
    .onConflictDoUpdate({
      target: table.source,
      set: { ...position, destinationIndex },
    })
    .run();
}
