import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import { makeZerospinError } from '@zerospin/error';
import * as Schema from 'effect/Schema';

import { rpcMethod } from '../../makeRpcApi/makeRpcApi.js';
import { callActorRelease } from '../../ownerOperations/callActorRelease.js';
import { ServiceAccessApi } from '../../ServiceAccessApi/ServiceAccessApi.js';
import { ServiceAccessApiFailure } from '../../ServiceAccessApi/ServiceAccessApiFailure/ServiceAccessApiFailure.js';
import { ServiceSessionClaimsSchema } from '../../SystemRepo/sessionWebSocketTickets/SessionAdmissionSchema.js';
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
    const claims = yield* callActorRelease({
      release: { serviceName, serviceVersion },
      local: admitService(props),
      remote: (worker, systemId) =>
        worker.authenticateServiceActor(systemId, props),
    });
    if (!Schema.is(ServiceSessionClaimsSchema)(claims)) {
      return yield* makeZerospinError('identity-result-invalid');
    }
    return {
      serviceName,
      serviceVersion,
      actorName,
      actorVersion,
      claims,
    };
  },
  {
    onSuccess: state => new ServiceAccessApi(state),
    onFailure: failure => new ServiceAccessApiFailure(failure),
  },
);
