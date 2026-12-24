import {
  getOwnerReleaseBindingName,
  type IOwnerRelease,
} from '@zerospin/core/system/ownerReleaseDeployment';
import { env } from 'cloudflare:workers';

interface IOwnerReleaseFetcher {
  fetch(request: Request): Promise<Response>;
}

function isOwnerReleaseFetcher(value: unknown): value is IOwnerReleaseFetcher {
  return (
    typeof value === 'object' &&
    value !== null &&
    'fetch' in value &&
    typeof value.fetch === 'function'
  );
}

// Serialize the release address only. Callers may hold full commands or spent tickets.
export function setOwnerReleaseHeader(
  headers: Headers,
  release: IOwnerRelease,
) {
  const address =
    'aggregateName' in release
      ? {
          aggregateName: release.aggregateName,
          aggregateVersion: release.aggregateVersion,
        }
      : {
          serviceName: release.serviceName,
          serviceVersion: release.serviceVersion,
        };
  headers.set('x-zerospin-owner-release', JSON.stringify(address));
}

/** Route private POSTs to the exact source release. */
export function ownerReleaseFetch(
  bindings: object,
  release: IOwnerRelease,
  headers: Headers,
) {
  const routing = env.ZEROSPIN_HOSTED_INSTANCE_ROUTING;
  if (routing) {
    setOwnerReleaseHeader(headers, release);
    return routing;
  }
  if ('serviceName' in release) {
    const hosted: unknown = Reflect.get(
      bindings,
      'ZEROSPIN_HOSTED_SERVICE_DISPATCH',
    );
    if (hosted !== undefined) {
      headers.set('x-zerospin-service-name', release.serviceName);
      headers.set('x-zerospin-service-version', String(release.serviceVersion));
      return isOwnerReleaseFetcher(hosted) ? hosted : null;
    }
  }
  const direct: unknown = Reflect.get(
    bindings,
    getOwnerReleaseBindingName(release),
  );
  // Only an absent binding permits the colocated continuation mapper.
  if (direct === undefined) return undefined;
  return isOwnerReleaseFetcher(direct) ? direct : null;
}
