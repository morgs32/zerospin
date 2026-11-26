import type { IDb } from '@zerospin/core/drizzle/types';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { makeZerospinError } from '@zerospin/error';
import {
  readResourceBranchPage,
  resourcePageRequest,
} from '@zerospin/system-worker/resourceBranch/readResourceBranchPage';
import type { IResourceBranchCursor } from '@zerospin/system-worker/resourceBranch/resourceBranch';
import { genesisDispositionChainHash } from '@zerospin/system-worker/serviceDispositionChainHash/serviceDispositionChainHash';
import * as Schema from 'effect/Schema';

import { serviceVersionRepoDbConfig } from './serviceVersionRepoDbConfig.js';

export function readPage(
  db: IDb,
  release: IAnyServiceRelease,
  cursor: IResourceBranchCursor | null,
  minimumServiceIndex: number,
) {
  if (!Schema.is(resourcePageRequest)({ cursor, index: minimumServiceIndex })) {
    throw makeZerospinError('service-branch-cursor-invalid');
  }
  const { materializationHead } = serviceVersionRepoDbConfig.schema;
  return readResourceBranchPage(
    db,
    release.models,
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
