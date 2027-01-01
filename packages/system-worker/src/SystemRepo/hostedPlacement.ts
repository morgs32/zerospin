import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';

export const pendingHostedAttemptPrefix = 'hosted-attempt:';

export function hostedPlacement(release: IOwnerRelease) {
  const owner =
    'aggregateName' in release
      ? ['aggregate', release.aggregateName]
      : ['service', release.serviceName];
  const version =
    'aggregateVersion' in release
      ? release.aggregateVersion
      : release.serviceVersion;
  return JSON.stringify([...owner, 'release', version]);
}
