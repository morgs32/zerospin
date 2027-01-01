import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystemSpec } from '@zerospin/core/system/types';

export function isScheduleDispatcher(
  spec: ISystemSpec | null,
  release: IOwnerRelease,
) {
  return 'aggregateName' in release
    ? spec?.aggregates[release.aggregateName]?.scheduleDispatcher ===
        release.aggregateVersion
    : spec?.services[release.serviceName]?.scheduleDispatcher ===
        release.serviceVersion;
}
