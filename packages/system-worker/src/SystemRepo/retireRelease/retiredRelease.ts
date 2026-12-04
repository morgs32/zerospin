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
