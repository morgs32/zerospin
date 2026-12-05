import { DirectSystemServiceCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { and, eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import {
  deliveryPositionSchema,
  type IRecordedPosition,
} from '../commandOperations/recordedCommandProducer.js';

import { serviceChainDbConfig } from './serviceChainDbConfig.js';

/** A source operation keeps its destination index across retries and compaction. */
export function readRecordedServiceCommandAdmission(
  db: Pick<ITx<typeof serviceChainDbConfig>, 'select'>,
  source: string,
  position: IRecordedPosition,
) {
  const table = serviceChainDbConfig.schema.recordedCommandAdmissions;
  return db
    .select()
    .from(table)
    .where(
      and(
        eq(table.source, source),
        eq(table.sourceIndex, position.sourceIndex),
        eq(table.operationIndex, position.operationIndex),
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
    command: typeof DirectSystemServiceCommandSchema.Type,
  ) => Effect.Effect<ISystemSpec, E, R>,
) {
  const {
    source,
    position,
    command: encoded,
  } = yield* Schema.decodeUnknownEffect(
    Schema.Struct({
      source: producer.schema,
      position: deliveryPositionSchema,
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
    DirectSystemServiceCommandSchema,
  )(encoded, { onExcessProperty: 'error' }).pipe(
    mapParseError({
      code: 'service-produced-command-invalid',
      prefix: 'Invalid recorded Service command',
    }),
  );
  const address = producer.address(source);
  const recorded = () =>
    readRecordedServiceCommandAdmission(db, address, position) !== undefined;
  const registered = recorded()
    ? undefined
    : yield* validateFresh(command).pipe(
        Effect.catch(error =>
          recorded() ? Effect.succeed(undefined) : Effect.fail(error),
        ),
      );
  return { delivery: { source: address, position, command }, registered };
});
