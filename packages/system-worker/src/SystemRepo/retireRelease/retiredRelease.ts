import {
  ownerReleaseKey,
  type IOwnerRelease,
} from '@zerospin/core/system/ownerReleaseDeployment';
import { sha256 } from '@zerospin/core/utils/sha256';

import type { ISelectionStop } from '../../makeSelectionFanoutQueue/selectionStorage.js';

function retiredReleaseKey(release: IOwnerRelease) {
  return 'retiredRelease/' + ownerReleaseKey(release);
}

export function isReleaseRetired(kv: SyncKvStorage, release: IOwnerRelease) {
  return kv.get(retiredReleaseKey(release)) === true;
}

export function markReleaseRetired(kv: SyncKvStorage, release: IOwnerRelease) {
  kv.put(retiredReleaseKey(release), true);
}

const pendingReleaseRetirementPrefix = 'pending-release-retirement-group/';
const retiringReleasePrefix = 'retiring-release/';
const retiredReleaseGroupPrefix = 'retired-release-group/';

export type IRetirementSelectionStop = {
  release: IOwnerRelease;
  stop: ISelectionStop;
};

export type IPendingReleaseRetirement = {
  releases: readonly IOwnerRelease[];
} & (
  | { phase: 'workflows' }
  | { phase: 'selections'; stops: readonly IRetirementSelectionStop[] }
);

function retiringReleaseKey(release: IOwnerRelease) {
  return retiringReleasePrefix + ownerReleaseKey(release);
}

export function retirementGroupId(releases: readonly IOwnerRelease[]) {
  return sha256(JSON.stringify(releases.map(ownerReleaseKey).toSorted()));
}

export function readPendingReleaseRetirement(kv: SyncKvStorage, id: string) {
  return kv.get<IPendingReleaseRetirement>(pendingReleaseRetirementPrefix + id);
}

export function isReleaseRetirementComplete(kv: SyncKvStorage, id: string) {
  return kv.get(retiredReleaseGroupPrefix + id) === true;
}

export function readReleaseRetirementGroup(
  kv: SyncKvStorage,
  release: IOwnerRelease,
) {
  const id = kv.get<string>(retiringReleaseKey(release));
  return id === undefined ? undefined : readPendingReleaseRetirement(kv, id);
}

export function writePendingReleaseRetirement(
  kv: SyncKvStorage,
  id: string,
  retirement: IPendingReleaseRetirement,
) {
  kv.put(pendingReleaseRetirementPrefix + id, retirement);
}

export function startReleaseRetirement(
  kv: SyncKvStorage,
  id: string,
  releases: readonly IOwnerRelease[],
) {
  for (const release of releases) kv.put(retiringReleaseKey(release), id);
  writePendingReleaseRetirement(kv, id, { releases, phase: 'workflows' });
}

export function finishReleaseRetirement(
  kv: SyncKvStorage,
  id: string,
  releases: readonly IOwnerRelease[],
) {
  for (const release of releases) {
    markReleaseRetired(kv, release);
    kv.delete(retiringReleaseKey(release));
  }
  kv.put(retiredReleaseGroupPrefix + id, true);
  kv.delete(pendingReleaseRetirementPrefix + id);
}

export function hasPendingReleaseRetirement(kv: SyncKvStorage) {
  return !kv
    .list({ prefix: pendingReleaseRetirementPrefix, limit: 1 })
    [Symbol.iterator]()
    .next().done;
}

export function readPendingReleaseRetirements(kv: SyncKvStorage) {
  return Array.from(
    kv.list<IPendingReleaseRetirement>({
      prefix: pendingReleaseRetirementPrefix,
    }),
    ([, retirement]) => retirement,
  );
}

export function isReleaseClosed(kv: SyncKvStorage, release: IOwnerRelease) {
  return (
    isReleaseRetired(kv, release) ||
    kv.get(retiringReleaseKey(release)) !== undefined
  );
}

export function isReleaseDraining(kv: SyncKvStorage, release: IOwnerRelease) {
  return readReleaseRetirementGroup(kv, release)?.phase === 'workflows';
}
