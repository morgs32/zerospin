import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { requireDevelopmentSystemReady } from '../developmentHistory.js';
import { rpcMethod, rpcRequestSchema } from '../makeRpcApi/makeRpcApi.js';
import { getServiceVersionRepo } from '../ServiceVersionRepo/getServiceVersionRepo.js';
import { requireServiceAccess } from '../ServiceVersionRepo/requireServiceAccess.js';
import type { IServiceVersionRepo } from '../ServiceVersionRepo/types.js';
import { getInstanceSystemId } from '../workerConfiguration/getInstanceSystemId.js';

import { Initialized } from './Initialized.js';

export const readResource = rpcMethod({
  name: 'ServiceAccessApi.readResource',
  schema: rpcRequestSchema(
    Schema.mutable(
      Schema.Tuple([
        Schema.Struct({
          modelName: Schema.NonEmptyString,
          id: Schema.NonEmptyString,
        }),
      ]),
    ),
  ),
  parseError: {
    code: 'service-resource-request-invalid',
    prefix: 'Invalid Service Actor resource request',
  },
  linked: true,
})(
  function* ([{ modelName, id }]) {
    const {
      serviceName,
      serviceVersion,
      actorName,
      actorVersion,
      claims,
      projection,
    } = yield* Initialized;
    yield* requireDevelopmentSystemReady();
    const check = requireServiceAccess({
      systemId: getInstanceSystemId(),
      serviceName,
      serviceVersion,
      actorName,
      actorVersion,
      claims,
    });
    yield* check;
    const repo: Pick<IServiceVersionRepo, 'readActorResource'> =
      yield* getServiceVersionRepo({
        key: { systemId: getInstanceSystemId(), serviceName, serviceVersion },
      });
    return yield* Effect.promise(() =>
      repo.readActorResource({
        actorName,
        actorVersion,
        projection,
        modelName,
        id,
      }),
    ).pipe(
      Effect.flatMap(readRpcEnvelope),
      Effect.tap(() => check),
    );
  },
  {
    onSuccess: success => ({ _tag: 'Success' as const, success }),
    onFailure: failure => ({ _tag: 'Failure' as const, failure }),
  },
);
