import type { IDb } from '@zerospin/core/drizzle/types';
import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import { getServiceSelectionSubscriptions } from '@zerospin/core/system/selectionSubscriptions';
import { makeZerospinError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import * as Effect from 'effect/Effect';

import { getAcceptedSystemSpec } from '../getAcceptedSystemSpec/getAcceptedSystemSpec.js';
import { initializeServiceSelection } from '../initialize/initializeSelections.js';
import { isReleaseRetired } from '../retireRelease/retiredRelease.js';
import { selectionReadinessKey } from '../selectionReadiness.js';
import type { systemRepoDbConfig } from '../systemRepoDbConfig.js';

export const getExecutableOwnerSpec = makeFn(
  'SystemRepo.getExecutableOwnerSpec',
)(function* (props: {
  db: IDb<typeof systemRepoDbConfig>;
  kv: SyncKvStorage;
  release: IOwnerRelease;
  systemId: string;
  aggregateId?: string | undefined;
}) {
  const { db, kv, release, aggregateId, systemId } = props;
  if (isReleaseRetired(kv, release)) {
    return yield* makeZerospinError('owner-release-retired');
  }
  const readiness = kv.get(selectionReadinessKey(release));
  if (readiness === 'pending') {
    return yield* makeZerospinError('owner-release-not-ready');
  }
  const spec = yield* getAcceptedSystemSpec({ db, selection: release });
  if (
    !spec ||
    readiness !== 'ready' ||
    !('aggregateName' in release) ||
    aggregateId === undefined
  ) {
    return spec;
  }

  // A release can already be ready when a new Organization is created.
  // Initialize only that instance, without reopening any existing grant.
  const key = selectionReadinessKey(release, aggregateId);
  if (kv.get(key) === 'ready') return spec;
  const subscriptions = getServiceSelectionSubscriptions(spec, {
    systemId,
    ...release,
    aggregateId,
  });
  yield* Effect.forEach(subscriptions, initializeServiceSelection, {
    concurrency: 8,
    discard: true,
  });
  if (isReleaseRetired(kv, release)) {
    return yield* makeZerospinError('owner-release-retired');
  }
  kv.put(key, 'ready');
  return spec;
});
