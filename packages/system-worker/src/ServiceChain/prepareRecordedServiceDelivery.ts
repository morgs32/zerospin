import { RecordedServiceInputSchema } from '@zerospin/core/contracts/CommandSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import {
  deliveryPositionSchema,
  readRecordedPosition,
  type IRecordedAdmissionEvidence,
} from '../commandOperations/recordedCommandProducer.js';

import type { serviceChainDbConfig } from './serviceChainDbConfig.js';

export const prepareRecordedServiceDelivery = Effect.fn(
  'ServiceChain.prepareRecordedServiceDelivery',
)(function* <SOURCE extends { systemId: string }, E, R>(props: {
  chain: {
    db: IDb<typeof serviceChainDbConfig>;
    key: { systemId: string };
    activate: () => Promise<void>;
  };
  producer: {
    schema: Schema.Codec<SOURCE>;
    address: (source: SOURCE) => string;
  };
  input: unknown;
  validateFresh: (
    command: typeof RecordedServiceInputSchema.Type,
    source: string,
    position: typeof deliveryPositionSchema.Type,
    producer: SOURCE,
  ) => Effect.Effect<IRecordedAdmissionEvidence, E, R>;
}) {
  const { chain, producer, input, validateFresh } = props;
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
  if (source.systemId !== chain.key.systemId) {
    return yield* makeZerospinError('service-command-producer-mismatch');
  }
  const command = yield* Schema.decodeUnknownEffect(RecordedServiceInputSchema)(
    encoded,
    { onExcessProperty: 'error' },
  ).pipe(
    mapParseError({
      code: 'service-produced-command-invalid',
      prefix: 'Invalid recorded Service command',
    }),
  );
  const address = producer.address(source);
  yield* Effect.promise(chain.activate);
  const hasPriorPosition = () =>
    readRecordedPosition(chain.db, address, position) !== undefined;
  const evidence = hasPriorPosition()
    ? undefined
    : yield* validateFresh(command, address, position, source).pipe(
        Effect.catch(error =>
          hasPriorPosition() ? Effect.succeed(undefined) : Effect.fail(error),
        ),
      );
  return { delivery: { source: address, position, command }, evidence };
});
