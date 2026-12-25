import { AggregateAuthenticationRequestSchema } from '@zerospin/core/identity/AggregateAuthenticationRequestSchema';

import { AggregateAccessApi } from '../../AggregateAccessApi/AggregateAccessApi.js';
import { AggregateAccessApiFailure } from '../../AggregateAccessApi/AggregateAccessApiFailure/AggregateAccessApiFailure.js';
import { rpcMethod } from '../../makeRpcApi/makeRpcApi.js';
import { authenticateAggregateActor } from '../../ownerOperations/authenticateActor.js';
import { Initialized } from '../Initialized.js';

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
    const claims = yield* authenticateAggregateActor({
      aggregateName,
      aggregateVersion,
      actorName,
      actorVersion,
      request,
    });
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
