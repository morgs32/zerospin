import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';

import { readAggregateEnrollment } from './readAggregateEnrollment.js';

/** Read the predecessor and inclusive replay watermark captured for a rebuild at enrollment. */
export const readAggregatePredecessor = Effect.fn(
  'AggregateChain.readAggregatePredecessor',
)(function* (
  db: IDb,
  aggregateName: string,
  props: { aggregateVersion: number },
  recoveryRegistry: IRecoveryRegistry,
  activate: () => Promise<void>,
) {
  const { aggregateVersion } = yield* Schema.decodeUnknownEffect(
    Schema.Struct({ aggregateVersion: VersionSchema }),
  )(props).pipe(
    mapParseError({
      code: 'aggregate-predecessor-release-invalid',
      prefix: 'Invalid Aggregate predecessor request',
    }),
  );
  yield* Effect.promise(activate);
  const subscriber = yield* readAggregateEnrollment(
    db,
    aggregateName,
    aggregateVersion,
    recoveryRegistry,
  );
  if (subscriber === undefined) {
    return yield* makeZerospinError('aggregate-predecessor-watermark-missing');
  }
  const predecessor = subscriber.rebuildFrom;
  if (predecessor === null) {
    return yield* makeZerospinError('aggregate-predecessor-unavailable');
  }
  return {
    aggregateVersion: predecessor,
    aggregateIndex: subscriber.initializationThroughIndex,
  };
});
