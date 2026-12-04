import type { IDb } from '@zerospin/core/drizzle/types';
import {
  OwnerReleaseSchema,
  type IOwnerRelease,
} from '@zerospin/core/system/ownerReleaseDeployment';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import * as Schema from 'effect/Schema';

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
  const { db, kv } = props;
  const release = yield* Schema.decodeUnknownEffect(OwnerReleaseSchema)(
    props.release,
    { onExcessProperty: 'error' },
  ).pipe(
    mapParseError({
      code: 'owner-release-invalid',
      prefix: 'Invalid owner release',
    }),
  );
  if (isReleaseRetired(kv, release)) {
    return yield* makeZerospinError('owner-release-retired');
  }
  return yield* getAcceptedSystemSpec({ db, selection: release });
});
