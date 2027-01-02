import { System } from '@zerospin/core/system/System';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { validateAggregateSessionLock } from '../AggregateVersionRepo/authorizeAggregateSession/validateAggregateSessionLock.js';
import { bindProjection } from '../projection/actorProjection.js';
import { validateServiceSessionLock } from '../ServiceAccessApi/authorize/authorizeServiceSession/validateServiceSessionLock/validateServiceSessionLock.js';
import type { ISessionAdmission } from '../SystemRepo/sessionWebSocketTickets/SessionAdmissionSchema.js';

export type IAggregateActorSessionAdmission = Extract<
  ISessionAdmission,
  { kind: 'aggregateActor' }
>;
export type IServiceActorSessionAdmission = Extract<
  ISessionAdmission,
  { kind: 'serviceActor' }
>;

const decodeClaims = <A extends Readonly<Record<string, unknown>>>(
  claims: unknown,
  schema: Schema.Codec<A>,
) =>
  Schema.decodeUnknownEffect(schema)(claims, {
    onExcessProperty: 'error',
    concurrency: 1,
  }).pipe(
    mapParseError({
      code: 'session-websocket-admission-invalid',
      prefix: 'Invalid session claims',
    }),
  );

/** Check the Session and its projection against the addressed release's declarations. */
export const resolveAggregateSessionModels = Effect.fn(
  'resolveAggregateSessionModels',
)(function* (admission: IAggregateActorSessionAdmission) {
  const { aggregateName, aggregateVersion, aggregateSessionLock } = admission;
  const system = yield* System;
  const aggregateRelease =
    system.aggregates[aggregateName]?.releases[aggregateVersion];
  if (aggregateRelease === undefined) {
    return yield* makeZerospinError('session-websocket-admission-invalid');
  }
  const { actor, models } = yield* validateAggregateSessionLock({
    aggregateRelease,
    sessionName: aggregateSessionLock.sessionName,
    aggregateSessionLock,
  });
  if (!actor.claimsSchema || !actor.exposedModels) {
    return yield* makeZerospinError('session-websocket-admission-invalid');
  }
  const claims = yield* decodeClaims(admission.claims, actor.claimsSchema);
  if (
    claims.aggregateId !== admission.aggregateId ||
    !isEqual(
      admission.claims.projection,
      yield* bindProjection({ actor, identity: admission.claims.identity }),
    )
  ) {
    return yield* makeZerospinError('session-websocket-admission-invalid');
  }
  return models;
});

// Ticket validation must never return executable model declarations over RPC.
export const validateNativeAggregateActorSession = (
  admission: IAggregateActorSessionAdmission,
) => resolveAggregateSessionModels(admission).pipe(Effect.asVoid);

export const validateNativeServiceActorSession = Effect.fn(
  'validateNativeServiceActorSession',
)(function* (admission: IServiceActorSessionAdmission) {
  const { serviceName, serviceVersion, serviceSessionLock } = admission;
  const { actor } = yield* validateServiceSessionLock({
    serviceName,
    serviceVersion,
    sessionName: serviceSessionLock.sessionName,
    serviceSessionLock,
  });
  if (!actor.claimsSchema || !actor.exposedModels) {
    return yield* makeZerospinError('session-websocket-admission-invalid');
  }
  yield* decodeClaims(admission.claims, actor.claimsSchema);
  if (
    !isEqual(
      admission.projection,
      yield* bindProjection({ actor, identity: admission.claims.identity }),
    )
  ) {
    return yield* makeZerospinError('session-websocket-admission-invalid');
  }
});
