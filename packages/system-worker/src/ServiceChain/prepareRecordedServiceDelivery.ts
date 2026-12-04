import { EncodedSystemServiceCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { and, eq, or } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { serviceChainDbConfig } from './serviceChainDbConfig.js';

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
const positionSchema = Schema.Struct({ sourceIndex, operationIndex });
export type IRecordedServicePosition = typeof positionSchema.Type;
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

/** Either a repeated command ID or producer position requires checking the original admission. */
export function readRecordedServiceCommandAdmission(
  db: Pick<ITx<typeof serviceChainDbConfig>, 'select'>,
  source: string,
  position: IRecordedServicePosition,
  commandId: string,
) {
  const table = serviceChainDbConfig.schema.recordedCommandAdmissions;
  return db
    .select()
    .from(table)
    .where(
      or(
        eq(table.commandId, commandId),
        and(
          eq(table.source, source),
          eq(table.sourceIndex, position.sourceIndex),
          eq(table.operationIndex, position.operationIndex),
        ),
      ),
    )
    .get();
}

export const prepareRecordedServiceDelivery = Effect.fn(
  'ServiceChain.prepareRecordedServiceDelivery',
)(function* <SOURCE extends { systemId: string }, E, R>(
  db: IDb<typeof serviceChainDbConfig>,
  key: { systemId: string },
  producer: {
    schema: Schema.Codec<SOURCE>;
    address: (source: SOURCE) => string;
  },
  input: unknown,
  validateFresh: (
    command: typeof EncodedSystemServiceCommandSchema.Type,
  ) => Effect.Effect<ISystemSpec | undefined, E, R>,
) {
  const {
    source,
    position,
    command: encoded,
  } = yield* Schema.decodeUnknownEffect(
    Schema.Struct({
      source: producer.schema,
      position: positionSchema,
      command: Schema.Unknown,
    }),
  )(input, { onExcessProperty: 'error' }).pipe(
    mapParseError({
      code: 'service-command-producer-invalid',
      prefix: 'Invalid recorded command delivery',
    }),
  );
  if (source.systemId !== key.systemId) {
    return yield* makeZerospinError('service-command-producer-mismatch');
  }
  const command = yield* Schema.decodeUnknownEffect(
    EncodedSystemServiceCommandSchema,
  )(encoded, { onExcessProperty: 'error' }).pipe(
    mapParseError({
      code: 'service-produced-command-invalid',
      prefix: 'Invalid recorded Service command',
    }),
  );
  const address = producer.address(source);
  const recorded = () =>
    readRecordedServiceCommandAdmission(db, address, position, command.id) !==
    undefined;
  const registered = recorded()
    ? undefined
    : yield* validateFresh(command).pipe(
        Effect.catch(error =>
          recorded() ? Effect.succeed(undefined) : Effect.fail(error),
        ),
      );
  return { delivery: { source, position, command }, registered };
});
