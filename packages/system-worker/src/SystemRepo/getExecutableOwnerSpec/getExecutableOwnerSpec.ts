import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import { makeZerospinError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import { env } from 'cloudflare:workers';

import { getAcceptedSystemSpec } from '../getAcceptedSystemSpec/getAcceptedSystemSpec.js';
import { readHostedServing } from '../hostedDeployment/hostedDeployment.js';
import { initializeAggregateSubscriptions } from '../initialize/initializeSelections.js';
import { readCurrentSystemSpecHash } from '../requireAcceptedSystemSpec.js';
import { isReleaseClosed } from '../retireRelease/retiredRelease.js';
import { authorizeSelectionEnrollment } from '../retireRelease/selectionRetirement.js';
import {
  LOCAL_SELECTION_REGISTRATION_ID,
  selectionReadinessKey,
} from '../selectionReadiness.js';
import type { systemRepoDbConfig } from '../systemRepoDbConfig.js';

function firstUseInitializationId(
  db: Pick<IDb<typeof systemRepoDbConfig>, 'select'>,
  kv: SyncKvStorage,
  key: string,
) {
  const hash = readCurrentSystemSpecHash(db);
  if (!env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY) {
    return JSON.stringify([
      'first-use',
      key,
      hash,
      kv.get(LOCAL_SELECTION_REGISTRATION_ID),
    ]);
  }
  const { catalogOrder, servingOrder, activatingAttemptId, servingAttemptId } =
    readHostedServing(kv);
  return JSON.stringify([
    'first-use',
    key,
    hash,
    catalogOrder,
    servingOrder,
    activatingAttemptId ?? servingAttemptId,
  ]);
}

const grantFirstUse = makeTx('SystemRepo.grantFirstUse')(function* (
  tx: ITx<typeof systemRepoDbConfig>,
  props: {
    kv: SyncKvStorage;
    release: IOwnerRelease;
    key: string;
    captured: string;
  },
) {
  const { kv, release, key, captured } = props;
  if (isReleaseClosed(kv, release)) {
    return yield* makeZerospinError('owner-release-retired');
  }
  if (
    firstUseInitializationId(tx, kv, key) !== captured ||
    kv.get(selectionReadinessKey(release)) !== 'ready'
  ) {
    return yield* makeZerospinError('owner-release-not-ready');
  }
  kv.put(key, 'ready');
});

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
  if (readiness === 'pending' || readiness === 'history-only') {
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
  const captured = firstUseInitializationId(db, kv, key);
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
          firstUseInitializationId(db, kv, key) === captured &&
          !isReleaseClosed(kv, release),
      }),
  );
  // Recheck the catalog generation, not only its hash: a replacement can
  // carry the same declaration while the original owner RPC is outstanding.
  yield* grantFirstUse(db, { kv, release, key, captured });
  return spec;
});
