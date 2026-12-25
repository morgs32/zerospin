import { AggregateActorFactsSchema } from '@zerospin/core/aggregateSession/sessionIdentityBindings';
import { ActorFactsSchema } from '@zerospin/core/contracts/CommandSchema';
import { mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { authenticateAggregate } from '../AggregateApi/authenticate/authenticateAggregate/authenticateAggregate.js';
import { ProjectionValues } from '../projection/actorProjection.js';
import { admitService } from '../ServiceApi/admit/admitService/admitService.js';

import { callActorRelease } from './callActorRelease.js';

/** Validate the release reply before either binding a direct command or issuing a Session capability. */
export function authenticateAggregateActor(
  props: Parameters<typeof authenticateAggregate>[0],
) {
  const { aggregateName, aggregateVersion } = props;
  return callActorRelease({
    release: { aggregateName, aggregateVersion },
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
}

const ServiceActorBinding = Schema.Struct({
  claims: ActorFactsSchema,
  projection: ProjectionValues,
});

export function authenticateServiceActor(
  props: Parameters<typeof admitService>[0],
) {
  const { serviceName, serviceVersion } = props;
  return callActorRelease({
    release: { serviceName, serviceVersion },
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
}
