import { AggregateAuthenticationRequestSchema } from '@zerospin/core/identity/AggregateAuthenticationRequestSchema';
import { mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { AggregateAccessApi } from '../../AggregateAccessApi/AggregateAccessApi.js';
import { AggregateAccessApiFailure } from '../../AggregateAccessApi/AggregateAccessApiFailure/AggregateAccessApiFailure.js';
import { rpcMethod } from '../../makeRpcApi/makeRpcApi.js';
import { callActorRelease } from '../../ownerOperations/callActorRelease.js';
import { AggregateSessionClaimsSchema } from '../../SystemRepo/sessionWebSocketTickets/SessionAdmissionSchema.js';
import { Initialized } from '../Initialized.js';

import { authenticateAggregate } from './authenticateAggregate/authenticateAggregate.js';

/** Authenticate the selected Actor for the requested Aggregate. */
export const authenticate = rpcMethod({
  name: 'AggregateApi.authenticate',
  schema: AggregateAuthenticationRequestSchema,
  parseError: {
    code: 'aggregate-identity-arguments-invalid',
    prefix: 'Invalid aggregate identity arguments',
  },
})(
  function* (request) {
    const { aggregateName, aggregateVersion, actorName, actorVersion } =
      yield* Initialized;
    const props = {
      aggregateName,
      aggregateVersion,
      actorName,
      actorVersion,
      request,
    };
    const claims = yield* callActorRelease({
      release: { aggregateName, aggregateVersion },
      local: authenticateAggregate(props),
      remote: (worker, systemId) =>
        worker.authenticateAggregateActor(systemId, props),
    }).pipe(
      Effect.flatMap(value =>
        Schema.decodeUnknownEffect(AggregateSessionClaimsSchema)(value, {
          onExcessProperty: 'error',
        }),
      ),
      mapParseError({
        code: 'identity-result-invalid',
        prefix: 'Invalid verified Actor facts',
      }),
    );
    return {
      aggregateName,
      aggregateVersion,
      actorName,
      actorVersion,
      claims,
    };
  },
  {
    onSuccess: state => new AggregateAccessApi(state),
    onFailure: failure => new AggregateAccessApiFailure(failure),
  },
);
