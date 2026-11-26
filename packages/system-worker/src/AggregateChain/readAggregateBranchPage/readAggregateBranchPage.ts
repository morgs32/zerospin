import type { IDb } from '@zerospin/core/drizzle/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { getAggregateVersionRepo } from '../../AggregateVersionRepo/getAggregateVersionRepo.js';
import type { IResourceBranchCursor } from '../../resourceBranch/resourceBranch.js';
import { readAggregatePredecessor } from '../readAggregatePredecessor.js';

export const readAggregateBranchPage = Effect.fn(
  'AggregateChain.readAggregateBranchPage',
)(function* (props: {
  db: IDb;
  key: { systemId: string; aggregateName: string; aggregateId: string };
  aggregateVersion: number;
  cursor: IResourceBranchCursor | null;
}) {
  const point = yield* readAggregatePredecessor(props.db, props);
  if (
    point.subscriber.branchFrom === null ||
    point.subscriber.acknowledgedAggregateIndex >= point.aggregateIndex
  ) {
    return yield* makeZerospinError('aggregate-branch-import-not-pending');
  }
  const predecessor = yield* getAggregateVersionRepo({
    key: { ...props.key, aggregateVersion: point.aggregateVersion },
  });
  return yield* Effect.promise(() =>
    predecessor.readPage(props.cursor, point.aggregateIndex),
  ).pipe(Effect.flatMap(readRpcEnvelope));
});
