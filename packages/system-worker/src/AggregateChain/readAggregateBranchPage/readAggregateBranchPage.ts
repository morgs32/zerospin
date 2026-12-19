import type { IDb } from '@zerospin/core/drizzle/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { getAggregateVersionRepo } from '../../AggregateVersionRepo/getAggregateVersionRepo.js';
import type { IRecoveryRegistry } from '../../makeRecoveryRegistry/makeRecoveryRegistry.js';
import type { IResourceBranchCursor } from '../../resourceBranch/resourceBranch.js';
import { readAggregateEnrollment } from '../readAggregateEnrollment.js';

export const readAggregateBranchPage = Effect.fn(
  'AggregateChain.readAggregateBranchPage',
)(function* (props: {
  db: IDb;
  key: { systemId: string; aggregateName: string; aggregateId: string };
  aggregateVersion: number;
  recoveryRegistry: IRecoveryRegistry;
  cursor: IResourceBranchCursor | null;
}) {
  const branch = yield* readAggregateEnrollment(
    props.db,
    props.key.aggregateName,
    props.aggregateVersion,
    props.recoveryRegistry,
  );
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
  const readPage = Effect.promise(() =>
    predecessor.readPage(props.cursor, pendingBranchFloor),
  ).pipe(Effect.flatMap(readRpcEnvelope));
  return yield* readPage.pipe(
    Effect.catch(error => {
      if (
        error.code !== 'aggregate-branch-predecessor-pending' ||
        pendingBranchFloor === 0
      ) {
        return Effect.fail(error);
      }
      // An omitted predecessor no longer receives pushes. Its branch can still pull the pinned floor.
      return Effect.promise(async () => {
        using subscriber = await predecessor.replayCommandsFanoutSubscriber(
          props.key,
        );
        return await subscriber.catchup(pendingBranchFloor);
      }).pipe(Effect.flatMap(readRpcEnvelope), Effect.andThen(readPage));
    }),
  );
});
