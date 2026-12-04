import {
  ownerReleaseKey,
  OwnerReleaseSchema,
  type IOwnerRelease,
} from '@zerospin/core/system/ownerReleaseDeployment';
import * as Schema from 'effect/Schema';

export const ReleaseUseRegistration = Schema.Struct({
  release: OwnerReleaseSchema,
  repoType: Schema.Literals(['AggregateVersionRepo', 'ServiceVersionRepo']),
  repoName: Schema.NonEmptyString,
  durableObjectId: Schema.NonEmptyString,
  registrationId: Schema.NonEmptyString,
});

export type IReleaseUseRegistration = typeof ReleaseUseRegistration.Type;
export type IPinnedReadCount = { method: string; count: number };

export function releaseUsePrefix(release: IOwnerRelease): string {
  return 'releaseUse/' + ownerReleaseKey(release) + '/';
}

export function releaseUseKey(registration: IReleaseUseRegistration): string {
  return (
    releaseUsePrefix(registration.release) +
    JSON.stringify([
      registration.repoType,
      registration.repoName,
      registration.durableObjectId,
      registration.registrationId,
    ])
  );
}

export function registeredReleaseUses(
  kv: SyncKvStorage,
  release: IOwnerRelease,
) {
  return Array.from(
    kv.list<IReleaseUseRegistration>({ prefix: releaseUsePrefix(release) }),
    ([, registration]) => registration,
  );
}
