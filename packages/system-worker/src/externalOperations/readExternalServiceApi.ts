import type { IServiceApiRead } from '@zerospin/core/contracts/serviceApiDependencies';
import type { IReleaseApiMethods } from '@zerospin/core/systemApi/IReleaseApiRpc';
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
        using api: Disposable & IReleaseApiMethods = env.INSTANCE_ROUTER
          ? await env.INSTANCE_ROUTER.getExternalServiceApi(contractName, alias)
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
            ).getReleaseApi([method]);
        const { result } = await api[method]!(input);
        if (result._tag === 'Failure') throw result.failure;
        return result.success;
      },
      catch: error =>
        ensureZerospinError({ code: 'service-api-read-failed', error }),
    });
}
