import type { IDb } from '@zerospin/core/drizzle/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { getAggregateVersionRepo } from '../../AggregateVersionRepo/getAggregateVersionRepo.js';
import type { IResourceBranchCursor } from '../../resourceBranch/resourceBranch.js';
import { aggregateChainDbConfig } from '../aggregateChainDbConfig.js';

export const readAggregateBranchPage = Effect.fn(
  'AggregateChain.readAggregateBranchPage',
)(function* (props: {
  db: IDb;
  key: { systemId: string; aggregateName: string; aggregateId: string };
  aggregateVersion: number;
  cursor: IResourceBranchCursor | null;
}) {
  const { replaySubscribers } = aggregateChainDbConfig.schema;
  const branch = props.db
    .select()
    .from(replaySubscribers)
    .where(eq(replaySubscribers.aggregateVersion, props.aggregateVersion))
    .get();
  if (
    !branch ||
    branch.branchFrom === null ||
    branch.pendingBranchFloor === null
  ) {
    return yield* makeZerospinError('aggregate-branch-import-not-pending');
  }
  const { branchFrom, pendingBranchFloor } = branch;
  const predecessor = yield* getAggregateVersionRepo({
    key: { ...props.key, aggregateVersion: branchFrom },
  });
  return yield* Effect.promise(() =>
    predecessor.readPage(props.cursor, pendingBranchFloor),
  ).pipe(Effect.flatMap(readRpcEnvelope));
});
