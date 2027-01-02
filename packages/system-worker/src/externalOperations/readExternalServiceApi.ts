import type { IServiceApiRead } from '@zerospin/core/contracts/serviceApiDependencies';
import { ensureZerospinError } from '@zerospin/error';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import { getServiceVersionRepo } from '../ServiceVersionRepo/getServiceVersionRepo.js';
import { getInstanceSystemId } from '../workerConfiguration/getInstanceSystemId.js';

import type { IExternalInvocationRead } from './externalInvocationRead.js';

export function readExternalServiceApi(
  source: IExternalInvocationRead['source'],
  claim: Omit<IExternalInvocationRead, 'source' | 'alias' | 'method'>,
): IServiceApiRead {
  return (alias, service, method, input) =>
    Effect.tryPromise({
      try: async () => {
        const read = { ...claim, source, alias, method };
        const serviceName = service.name;
        const serviceVersion = service.version;
        return env.INSTANCE_ROUTER
          ? await env.INSTANCE_ROUTER.readExternalServiceApi(
              claim.externalContractName,
              alias,
              read,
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
            ).readReleaseApi(read, input);
      },
      catch: error =>
        ensureZerospinError({ code: 'service-api-read-failed', error }),
    });
}
