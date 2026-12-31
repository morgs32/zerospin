import type { IServiceApiRead } from '@zerospin/core/contracts/serviceApiDependencies';
import { ensureZerospinError } from '@zerospin/error';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import { getServiceVersionRepo } from '../ServiceVersionRepo/getServiceVersionRepo.js';
import { getInstanceSystemId } from '../workerConfiguration/getInstanceSystemId.js';

export function readExternalServiceApi(contractName: string): IServiceApiRead {
  return (alias, service, method, input) =>
    Effect.tryPromise({
      try: async () => {
        const serviceName = service.name;
        const serviceVersion = service.version;
        return env.INSTANCE_ROUTER
          ? await env.INSTANCE_ROUTER.readExternalServiceApi(
              contractName,
              alias,
              method,
              input,
            )
          : await (
              await Effect.runPromise(
                getServiceVersionRepo({
                  key: {
                    systemId: getInstanceSystemId(),
                    serviceName,
                    serviceVersion,
                  },
                }),
              )
            ).readReleaseApi(method, input);
      },
      catch: error =>
        ensureZerospinError({ code: 'service-api-read-failed', error }),
    });
}
