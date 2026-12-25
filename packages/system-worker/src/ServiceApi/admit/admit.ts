import { ActorFactsSchema } from '@zerospin/core/contracts/CommandSchema';
import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import { mapParseError } from '@zerospin/error';
import * as Schema from 'effect/Schema';

import { rpcMethod } from '../../makeRpcApi/makeRpcApi.js';
import { callActorRelease } from '../../ownerOperations/callActorRelease.js';
import { ProjectionValues } from '../../projection/actorProjection.js';
import { ServiceAccessApi } from '../../ServiceAccessApi/ServiceAccessApi.js';
import { ServiceAccessApiFailure } from '../../ServiceAccessApi/ServiceAccessApiFailure/ServiceAccessApiFailure.js';
import { Initialized } from '../Initialized.js';

import { admitService } from './admitService/admitService.js';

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
    const props = {
      serviceName,
      serviceVersion,
      request: { credentials: request.credentials },
      actorName,
      actorVersion,
    };
    const binding = yield* callActorRelease({
      release: { serviceName, serviceVersion },
      local: admitService(props),
      remote: (worker, systemId) =>
        worker.authenticateServiceActor(systemId, props),
    });
    const { claims, projection } = yield* Schema.decodeUnknownEffect(
      Schema.Struct({ claims: ActorFactsSchema, projection: ProjectionValues }),
    )(binding, { onExcessProperty: 'error' }).pipe(
      mapParseError({
        code: 'identity-result-invalid',
        prefix: 'Invalid authenticated Service Actor binding',
      }),
    );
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
