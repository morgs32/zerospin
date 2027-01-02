import { getDeclaredOwnerRelease } from '@zerospin/core/system/getReleaseDependencies';
import {
  ownerReleaseKey,
  type IOwnerRelease,
} from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import * as Schema from 'effect/Schema';

import { getHostedReleases } from '../hostedBundleManifest.js';

import { isReleaseClosed } from './retireRelease/retiredRelease.js';
import {
  OwnerInitializationSchema,
  PENDING_OWNER_INITIALIZATION,
  type IOwnerInitialization,
} from './systemRepoDbConfig.js';

export const LOCAL_SELECTION_REGISTRATION_ID =
  'local-selection-registration-id';

/** Reject ambiguous retained work without changing the serving catalog. */
export function pendingOwnerInitializationConflict(
  kv: SyncKvStorage,
  currentHash: string | undefined,
) {
  const pending = kv.get(PENDING_OWNER_INITIALIZATION);
  if (
    pending !== undefined &&
    (!Schema.is(OwnerInitializationSchema)(pending) ||
      pending.hash !== currentHash)
  ) {
    return makeZerospinError({
      code: 'system-spec-invalid',
      message:
        'Pending owner initialization does not identify exactly one valid attempt for the current SystemSpec. Finish initialization on the serving deployment first.',
    });
  }
  return undefined;
}

export function ownerInitializationId(pending: IOwnerInitialization) {
  const { hash, hosted } = pending;
  // Keep the existing keys for every valid retained attempt, including the local null slot.
  return JSON.stringify(
    hosted
      ? ['startup', hash, hosted.catalogOrder, hosted.attemptId]
      : ['startup', hash, pending.localAttemptId, null],
  );
}

export function ownerStartupCheckpointPrefix(pending: IOwnerInitialization) {
  return 'selection-initialized/' + ownerInitializationId(pending) + '/';
}

export function clearOwnerStartupCheckpoints(
  kv: SyncKvStorage,
  pending: IOwnerInitialization,
) {
  for (const [key] of kv.list({
    prefix: ownerStartupCheckpointPrefix(pending),
  })) {
    kv.delete(key);
  }
}

export function selectionReadinessKey(
  release: IOwnerRelease,
  aggregateId?: string,
) {
  const prefix = 'selectionReadiness/' + ownerReleaseKey(release);
  return aggregateId === undefined ? prefix : prefix + '/' + aggregateId;
}

export function isHistoryOnlyBeforeActivation(
  kv: SyncKvStorage,
  release: IOwnerRelease,
) {
  return kv.get(selectionReadinessKey(release)) === 'history-only';
}

/** Immutable pins keep their successful grants even if a later deployment fails.
 * Newly installed consumers stay closed until the same attempt completes. */
export function recordSelectionReadiness(
  kv: SyncKvStorage,
  spec: ISystemSpec,
  phase: 'pending' | 'ready',
) {
  for (const release of getHostedReleases(spec)) {
    if (isReleaseClosed(kv, release)) continue;
    const { declared } = getDeclaredOwnerRelease(spec, release);
    if (declared.retired) continue;
    const key = selectionReadinessKey(release);
    if (!Object.keys(declared.subscriptions ?? {}).length) {
      if (isHistoryOnlyBeforeActivation(kv, release)) kv.delete(key);
      continue;
    }
    if (kv.get(key) !== 'ready') kv.put(key, phase);
  }
}
