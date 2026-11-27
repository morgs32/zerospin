import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { genesisDispositionChainHash } from '@zerospin/system-worker/aggregateDispositionChainHash/aggregateDispositionChainHash';
import { aggregateVersionRepoDbConfig } from '@zerospin/system-worker/AggregateVersionRepo/aggregateVersionRepoDbConfig';
import {
  readResourceChangePage,
  resourcePageRequest,
} from '@zerospin/system-worker/resourceBranch/readResourceChangePage';
import type { IResourceBranchCursor } from '@zerospin/system-worker/resourceBranch/resourceBranch';
import * as Schema from 'effect/Schema';

export function readPage(
  db: IDb,
  release: IAnyAggregateRelease,
  cursor: IResourceBranchCursor | null,
  minimumAggregateIndex = 0,
) {
  if (
    !Schema.is(resourcePageRequest)({ cursor, index: minimumAggregateIndex })
  ) {
    throw makeZerospinError('aggregate-branch-cursor-invalid');
  }
  const { materializationHead } = aggregateVersionRepoDbConfig.schema;
  return readResourceChangePage(
    db,
    release.models,
    cursor,
    {
      table: materializationHead,
      index: materializationHead.aggregateIndex,
      genesisHash: genesisDispositionChainHash,
    },
    (materializedThrough, branchThrough) => {
      if (
        (release.branchFrom !== undefined && branchThrough === null) ||
        materializedThrough < minimumAggregateIndex
      ) {
        throw makeZerospinError({
          code: 'aggregate-branch-predecessor-pending',
          extra: {
            minimumAggregateIndex,
            materializedThrough,
            retryable: true,
          },
        });
      }
    },
  );
}
