import type { IDb } from '@zerospin/core/drizzle/types';
import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import { makeZerospinError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';

import { getAcceptedSystemSpec } from '../getAcceptedSystemSpec/getAcceptedSystemSpec.js';
import { isReleaseRetired } from '../retireRelease/retiredRelease.js';
import type { systemRepoDbConfig } from '../systemRepoDbConfig.js';

export const getExecutableOwnerSpec = makeFn(
  'SystemRepo.getExecutableOwnerSpec',
)(function* (props: {
  db: IDb<typeof systemRepoDbConfig>;
  kv: SyncKvStorage;
  release: IOwnerRelease;
}) {
  const { db, kv, release } = props;
  if (isReleaseRetired(kv, release)) {
    return yield* makeZerospinError('owner-release-retired');
  }
  return yield* getAcceptedSystemSpec({ db, selection: release });
});
