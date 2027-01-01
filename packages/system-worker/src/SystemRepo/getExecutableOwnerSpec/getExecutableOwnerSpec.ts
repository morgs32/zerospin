import type { IDb } from '@zerospin/core/drizzle/types';
import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import { makeZerospinError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import * as Effect from 'effect/Effect';

import { getAcceptedSystemSpec } from '../getAcceptedSystemSpec/getAcceptedSystemSpec.js';
import { readHostedServing } from '../hostedDeployment/hostedDeployment.js';
import { initializeAggregateSubscriptions } from '../initialize/initializeSelections.js';
import { readCurrentSystemSpecHash } from '../requireAcceptedSystemSpec.js';
import { isReleaseClosed } from '../retireRelease/retiredRelease.js';
import { authorizeSelectionEnrollment } from '../retireRelease/selectionRetirement.js';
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
  if (isReleaseClosed(kv, release)) {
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
  const initializationId = () => {
    const {
      catalogOrder,
      servingOrder,
      activatingAttemptId,
      servingAttemptId,
    } = readHostedServing(kv);
    return JSON.stringify([
      'first-use',
      key,
      readCurrentSystemSpecHash(db),
      catalogOrder,
      servingOrder,
      activatingAttemptId ?? servingAttemptId,
    ]);
  };
  const captured = initializationId();
  yield* initializeAggregateSubscriptions(
    spec,
    {
      systemId,
      ...release,
      aggregateId,
    },
    captured,
    aggregateVersion => {
      const evaluator = {
        aggregateName: release.aggregateName,
        aggregateVersion,
      };
      return (
        !isReleaseClosed(kv, evaluator) &&
        kv.get(selectionReadinessKey(evaluator)) !== 'pending'
      );
    },
    (binding, subscriber) =>
      authorizeSelectionEnrollment(db, {
        kv,
        binding,
        subscriber,
        isCurrent: () =>
          initializationId() === captured && !isReleaseClosed(kv, release),
      }),
  );
  // Recheck the catalog generation, not only its hash: a replacement can
  // carry the same declaration while the original owner RPC is outstanding.
  yield* db.transaction(() => {
    if (isReleaseClosed(kv, release)) {
      return Effect.fail(makeZerospinError('owner-release-retired'));
    }
    if (
      initializationId() !== captured ||
      kv.get(selectionReadinessKey(release)) !== 'ready'
    ) {
      return Effect.fail(makeZerospinError('owner-release-not-ready'));
    }
    kv.put(key, 'ready');
    return Effect.void;
  });
  return spec;
});
