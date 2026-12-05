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
