import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import * as Schema from 'effect/Schema';

import { rpcMethod } from '../../makeRpcApi/makeRpcApi.js';
import { authenticateServiceActor } from '../../ownerOperations/authenticateActor.js';
import { ServiceAccessApi } from '../../ServiceAccessApi/ServiceAccessApi.js';
import { ServiceAccessApiFailure } from '../../ServiceAccessApi/ServiceAccessApiFailure/ServiceAccessApiFailure.js';
import { Initialized } from '../Initialized.js';

/** Validate input before admission; construct the capability after optional telemetry delivery. */
export const admit = rpcMethod({
  name: 'ServiceApi.admit',
  schema: Schema.Struct({
    credentials: Schema.Unknown,
    actorName: Schema.String,
    actorVersion: VersionSchema,
  }),
  parseError: {
    code: 'service-identity-arguments-invalid',
    prefix: 'Invalid service identity arguments',
  },
})(
  function* (request) {
    const { actorName, actorVersion } = request;
    const { serviceName, serviceVersion } = yield* Initialized;
    const { claims, projection } = yield* authenticateServiceActor({
      serviceName,
      serviceVersion,
      request: { credentials: request.credentials },
      actorName,
      actorVersion,
    });
    return {
      serviceName,
      serviceVersion,
      actorName,
      actorVersion,
      claims,
      projection,
    };
  },
  {
    onSuccess: state => new ServiceAccessApi(state),
    onFailure: failure => new ServiceAccessApiFailure(failure),
  },
);
