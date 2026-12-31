import { getDeclaredOwnerRelease } from '@zerospin/core/system/getReleaseDependencies';
import {
  ownerReleaseKey,
  type IOwnerRelease,
} from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystemSpec } from '@zerospin/core/system/types';

import { getHostedReleases } from '../hostedBundleManifest.js';

import type { IOwnerInitialization } from './systemRepoDbConfig.js';

export function ownerInitializationId(pending: IOwnerInitialization) {
  return JSON.stringify([
    'startup',
    pending.hash,
    pending.hosted?.catalogOrder ?? pending.localAttemptId,
    pending.hosted?.attemptId,
  ]);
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

/** Immutable pins keep their successful grants even if a later deployment fails.
 * Newly installed consumers stay closed until the same attempt completes. */
export function recordSelectionReadiness(
  kv: SyncKvStorage,
  spec: ISystemSpec,
  phase: 'pending' | 'ready',
) {
  for (const release of getHostedReleases(spec)) {
    if ('agentName' in release) continue;
    const { declared } = getDeclaredOwnerRelease(spec, release);
    if (!Object.keys(declared.subscriptions ?? {}).length) continue;
    const key = selectionReadinessKey(release);
    if (kv.get(key) !== 'ready') kv.put(key, phase);
  }
}
