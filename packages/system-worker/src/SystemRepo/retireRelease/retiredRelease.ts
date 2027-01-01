import {
  ownerReleaseKey,
  type IOwnerRelease,
} from '@zerospin/core/system/ownerReleaseDeployment';

function retiredReleaseKey(release: IOwnerRelease) {
  return 'retiredRelease/' + ownerReleaseKey(release);
}

export function isReleaseRetired(kv: SyncKvStorage, release: IOwnerRelease) {
  return kv.get(retiredReleaseKey(release)) === true;
}

export function markReleaseRetired(kv: SyncKvStorage, release: IOwnerRelease) {
  kv.put(retiredReleaseKey(release), true);
}

export const pendingReleaseRetirementPrefix = 'pending-release-retirement/';

export function pendingReleaseRetirementKey(release: IOwnerRelease) {
  return pendingReleaseRetirementPrefix + ownerReleaseKey(release);
}

export function isReleaseClosed(kv: SyncKvStorage, release: IOwnerRelease) {
  return (
    isReleaseRetired(kv, release) ||
    kv.get(pendingReleaseRetirementKey(release)) !== undefined
  );
}
