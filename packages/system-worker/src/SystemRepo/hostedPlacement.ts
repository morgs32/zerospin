import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';

export const pendingHostedAttemptPrefix = 'hosted-attempt:';

export function hostedPlacement(
  release: IOwnerRelease & { agentName?: string },
) {
  const owner =
    'aggregateName' in release
      ? ['aggregate', release.aggregateName]
      : ['service', release.serviceName];
  const role =
    release.agentName === undefined
      ? [
          'release',
          'aggregateVersion' in release
            ? release.aggregateVersion
            : release.serviceVersion,
        ]
      : ['agent', release.agentName];
  return JSON.stringify([...owner, ...role]);
}
