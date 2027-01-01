import type { IAggregateAuthenticationRequest } from '@zerospin/core/identity/types';
import { System } from '@zerospin/core/system/System';
import { makeZerospinError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import * as Effect from 'effect/Effect';

import { authenticateAggregateClaims } from './utils/authenticateAggregateClaims.js';

/**
 * Authenticate one exact aggregate actor and return its verified user.
 *
 * 1. Resolve the requested aggregate and actor version.
 * 2. Authenticate and validate the verified identity and expiry for the requested aggregate ID.
 */
export const authenticateAggregate = makeFn(
  'AggregateApi.authenticateAggregate',
  {
    root: true,
  },
)(function* (props: {
  aggregateName: string;
  aggregateVersion: number;
  actorName: string;
  actorVersion: number;
  request: IAggregateAuthenticationRequest;
}) {
  const { aggregateName, aggregateVersion, actorName, actorVersion, request } =
    props;
  const system = yield* System;
  // 1 — resolve the requested aggregate and actor version
  const aggregateRelease =
    system.aggregates[aggregateName]?.releases[aggregateVersion];
  if (aggregateRelease === undefined) {
    return yield* Effect.fail(
      makeZerospinError('identity-aggregate-unavailable'),
    );
  }
  const actor = aggregateRelease.actors[actorName];
  if (actor === undefined || actor.version !== actorVersion) {
    return yield* makeZerospinError('actor-version-unsupported');
  }

  // 2 — authenticate and validate the verified identity and expiry for the requested aggregate ID
  return yield* authenticateAggregateClaims({
    actor,
    request,
  });
});
