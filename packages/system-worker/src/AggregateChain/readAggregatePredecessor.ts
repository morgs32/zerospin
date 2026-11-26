import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { aggregateChainDbConfig } from './aggregateChainDbConfig.js';

/** Read the immutable release and index captured together at enrollment. */
export const readAggregatePredecessor = Effect.fn(
  'AggregateChain.readAggregatePredecessor',
)(function* (db: IDb, props: { aggregateVersion: number }) {
  const { aggregateVersion } = yield* Schema.decodeUnknownEffect(
    Schema.Struct({ aggregateVersion: VersionSchema }),
  )(props).pipe(
    mapParseError({
      code: 'aggregate-predecessor-release-invalid',
      prefix: 'Invalid Aggregate predecessor request',
    }),
  );
  const { replaySubscribers } = aggregateChainDbConfig.schema;
  const subscriber = db
    .select()
    .from(replaySubscribers)
    .where(eq(replaySubscribers.aggregateVersion, aggregateVersion))
    .get();
  if (subscriber === undefined) {
    return yield* makeZerospinError('aggregate-predecessor-watermark-missing');
  }
  const predecessor = subscriber.branchFrom ?? subscriber.rebuildFrom;
  if (predecessor === null) {
    return yield* makeZerospinError('aggregate-predecessor-unavailable');
  }
  return {
    subscriber,
    aggregateVersion: predecessor,
    aggregateIndex: subscriber.initializationThroughIndex,
  };
});
