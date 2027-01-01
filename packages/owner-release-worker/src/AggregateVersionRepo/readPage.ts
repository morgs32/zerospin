import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import type { IDb } from '@zerospin/core/drizzle/types';
import { visibleModels } from '@zerospin/core/models/selectionModels';
import { makeZerospinError } from '@zerospin/error';
import { genesisDispositionChainHash } from '@zerospin/system-worker/aggregateDispositionChainHash/aggregateDispositionChainHash';
import { aggregateVersionRepoDbConfig } from '@zerospin/system-worker/AggregateVersionRepo/aggregateVersionRepoDbConfig';
import { readResourceChangePage } from '@zerospin/system-worker/resourceBranch/readResourceChangePage';
import type {
  IBranchScheduleRead,
  IResourceBranchCursor,
} from '@zerospin/system-worker/resourceBranch/resourceBranch';

export function readPage(
  db: IDb,
  release: IAnyAggregateRelease,
  cursor: IResourceBranchCursor | null,
  minimumAggregateIndex?: number,
  schedule?: IBranchScheduleRead,
) {
  const { materializationHead } = aggregateVersionRepoDbConfig.schema;
  return readResourceChangePage(
    db,
    visibleModels(release),
    cursor,
    {
      table: materializationHead,
      index: materializationHead.aggregateIndex,
      genesisHash: genesisDispositionChainHash,
    },
    (materializedThrough, branchThrough) => {
      if (
        (release.branchFrom !== undefined && branchThrough === null) ||
        materializedThrough < (minimumAggregateIndex ?? 0)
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
    schedule,
    minimumAggregateIndex !== undefined &&
      Object.keys(release.scheduledContracts ?? {}).length > 0,
  );
}
