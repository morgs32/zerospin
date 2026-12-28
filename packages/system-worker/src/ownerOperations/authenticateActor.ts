import { AggregateActorFactsSchema } from '@zerospin/core/aggregateSession/sessionIdentityBindings';
import { ActorFactsSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { authenticateAggregate } from '../AggregateApi/authenticate/authenticateAggregate/authenticateAggregate.js';
import { findExecutableOwnerSpec } from '../getSystemSpec/getSystemSpec.js';
import { ProjectionValues } from '../projection/actorProjection.js';
import { admitService } from '../ServiceApi/admit/admitService/admitService.js';

import { callActorRelease } from './callActorRelease.js';

/** Validate the release reply before either binding a direct command or issuing a Session capability. */
export const authenticateAggregateActor = Effect.fn(
  'authenticateAggregateActor',
)(function* (props: Parameters<typeof authenticateAggregate>[0]) {
  const { aggregateName, aggregateVersion } = props;
  const release = { aggregateName, aggregateVersion };
  // The caller selected the ID. Leave its subscriptions to Session reads
  // and command admission after the Actor verifies the credentials.
  if ((yield* findExecutableOwnerSpec({ release })) === null) {
    return yield* makeZerospinError('identity-aggregate-unavailable');
  }
  return yield* callActorRelease({
    release,
    local: authenticateAggregate(props),
    remote: (worker, systemId) =>
      worker.authenticateAggregateActor(systemId, props),
  }).pipe(
    Effect.flatMap(value =>
      Schema.decodeUnknownEffect(AggregateActorFactsSchema)(value, {
        onExcessProperty: 'error',
      }),
    ),
    mapParseError({
      code: 'identity-result-invalid',
      prefix: 'Invalid verified Actor facts',
    }),
  );
});

const ServiceActorBinding = Schema.Struct({
  claims: ActorFactsSchema,
  projection: ProjectionValues,
});

export const authenticateServiceActor = Effect.fn('authenticateServiceActor')(
  function* (props: Parameters<typeof admitService>[0]) {
    const { serviceName, serviceVersion } = props;
    const release = { serviceName, serviceVersion };
    if ((yield* findExecutableOwnerSpec({ release })) === null) {
      return yield* makeZerospinError('identity-service-unavailable');
    }
    return yield* callActorRelease({
      release,
      local: admitService(props),
      remote: (worker, systemId) =>
        worker.authenticateServiceActor(systemId, props),
    }).pipe(
      Effect.flatMap(value =>
        Schema.decodeUnknownEffect(ServiceActorBinding)(value, {
          onExcessProperty: 'error',
        }),
      ),
      mapParseError({
        code: 'identity-result-invalid',
        prefix: 'Invalid authenticated Service Actor binding',
      }),
    );
  },
);
