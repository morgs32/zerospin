import {
  ownerReleaseKey,
  OwnerReleaseSchema,
  type IOwnerRelease,
} from '@zerospin/core/system/ownerReleaseDeployment';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { aggregateActorVersionRepoNameUtils } from '../../AggregateActorVersionRepo/aggregateActorVersionRepoName.js';
import { aggregateChainNameUtils } from '../../AggregateChain/aggregateChainName.js';
import { aggregateVersionRepoNameUtils } from '../../AggregateVersionRepo/aggregateVersionRepoName.js';
import { ExternalInvocationRead } from '../../externalOperations/externalInvocationRead.js';
import { serviceActorVersionRepoNameUtils } from '../../ServiceActorVersionRepo/serviceActorVersionRepoName.js';
import { serviceChainNameUtils } from '../../ServiceChain/serviceChainName.js';
import { serviceVersionRepoNameUtils } from '../../ServiceVersionRepo/serviceVersionRepoName.js';

export const ReleaseUseRegistration = Schema.Struct({
  release: OwnerReleaseSchema,
  repoType: Schema.Literals([
    'AggregateVersionRepo',
    'AggregateActorVersionRepo',
    'ServiceVersionRepo',
    'ServiceActorVersionRepo',
    'AggregateChain',
    'ServiceChain',
  ]),
  repoName: Schema.NonEmptyString,
  durableObjectId: Schema.NonEmptyString,
  registrationId: Schema.NonEmptyString,
});

export const PinnedReadRequest = Schema.Struct({
  ...ReleaseUseRegistration.fields,
  externalInvocation: Schema.optionalKey(ExternalInvocationRead),
});

export type IPinnedReadRequest = typeof PinnedReadRequest.Type;
export type IReleaseUseRegistration = typeof ReleaseUseRegistration.Type;
export type IPinnedReadRepoType = Exclude<
  IReleaseUseRegistration['repoType'],
  'AggregateChain' | 'ServiceChain'
>;
export type IPinnedReadCount = { method: string; count: number };

const releaseUseNames = {
  AggregateChain: aggregateChainNameUtils,
  ServiceChain: serviceChainNameUtils,
  AggregateVersionRepo: aggregateVersionRepoNameUtils,
  AggregateActorVersionRepo: aggregateActorVersionRepoNameUtils,
  ServiceVersionRepo: serviceVersionRepoNameUtils,
  ServiceActorVersionRepo: serviceActorVersionRepoNameUtils,
};

export const resolveReleaseUseOwner = Effect.fn(
  'SystemRepo.resolveReleaseUseOwner',
)(function* (props: {
  env: Cloudflare.Env;
  systemId: string;
  registration: IReleaseUseRegistration;
}) {
  const { env, systemId, registration } = props;
  const { release, repoName, repoType } = registration;
  if (
    (repoType === 'AggregateChain' &&
      env.AGGREGATE_CHAIN.idFromName(repoName).toString() !==
        registration.durableObjectId) ||
    (repoType === 'ServiceChain' &&
      env.SERVICE_CHAIN.idFromName(repoName).toString() !==
        registration.durableObjectId)
  ) {
    return undefined;
  }
  const key = yield* releaseUseNames[repoType].parseName(repoName);
  if (key.systemId !== systemId) return undefined;
  if ('aggregateName' in key) {
    if (
      !('aggregateName' in release) ||
      key.aggregateName !== release.aggregateName ||
      ('aggregateVersion' in key &&
        key.aggregateVersion !== release.aggregateVersion)
    ) {
      return;
    }
  } else if (
    !('serviceName' in release) ||
    key.serviceName !== release.serviceName ||
    ('serviceVersion' in key && key.serviceVersion !== release.serviceVersion)
  ) {
    return;
  }
  return key;
});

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
