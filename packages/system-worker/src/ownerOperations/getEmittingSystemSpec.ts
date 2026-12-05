import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import { getSystemSpec } from '../getSystemSpec/getSystemSpec.js';
import { getInstanceSystemId } from '../workerConfiguration/getInstanceSystemId.js';
import { readExecutingSystemSpec } from '../workerConfiguration/workerConfiguration.js';

/** Resolve the addressed release's declarations, including for work retained after retirement. */
export const getEmittingSystemSpec = Effect.fn('getEmittingSystemSpec')(
  function* (release: IOwnerRelease) {
    if (
      env.ZEROSPIN_HOSTED_REGISTRATION ||
      env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY
    ) {
      return yield* getSystemSpec(getInstanceSystemId(), release);
    }
    if ('serviceName' in release && env.ZEROSPIN_HOSTED_SERVICE_DISPATCH) {
      return yield* getSystemSpec(getInstanceSystemId(), release);
    }
    const spec = readExecutingSystemSpec();
    const declared =
      'aggregateName' in release
        ? spec.aggregates[release.aggregateName]?.releases[
            release.aggregateVersion
          ]
        : spec.services[release.serviceName]?.releases[release.serviceVersion];
    if (declared !== undefined) return spec;

    return yield* getSystemSpec(getInstanceSystemId(), release);
  },
);
