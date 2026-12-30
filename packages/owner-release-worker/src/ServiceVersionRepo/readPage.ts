import type { IDb } from '@zerospin/core/drizzle/types';
import { visibleModels } from '@zerospin/core/models/selectionModels';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { makeZerospinError } from '@zerospin/error';
import { readResourceChangePage } from '@zerospin/system-worker/resourceBranch/readResourceChangePage';
import type { IResourceBranchCursor } from '@zerospin/system-worker/resourceBranch/resourceBranch';
import { genesisDispositionChainHash } from '@zerospin/system-worker/serviceDispositionChainHash/serviceDispositionChainHash';
import { serviceVersionRepoDbConfig } from '@zerospin/system-worker/ServiceVersionRepo/serviceVersionRepoDbConfig';

export function readPage(
  db: IDb,
  release: IAnyServiceRelease,
  cursor: IResourceBranchCursor | null,
  minimumServiceIndex = 0,
) {
  const { materializationHead } = serviceVersionRepoDbConfig.schema;
  return readResourceChangePage(
    db,
    visibleModels(release),
    cursor,
    {
      table: materializationHead,
      index: materializationHead.serviceIndex,
      genesisHash: genesisDispositionChainHash,
    },
    (materializedThrough, branchThrough) => {
      if (
        (release.branchFrom !== undefined && branchThrough === null) ||
        materializedThrough < minimumServiceIndex
      ) {
        throw makeZerospinError({
          code: 'service-branch-predecessor-pending',
          extra: { minimumServiceIndex, materializedThrough, retryable: true },
        });
      }
    },
  );
}
