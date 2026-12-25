import {
  ownerReleaseKey,
  type IOwnerRelease,
} from '@zerospin/core/system/ownerReleaseDeployment';
import { System } from '@zerospin/core/system/System';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { aggregateActorVersionChainNameUtils } from '../AggregateActorVersionChain/aggregateActorVersionChainName.js';
import { validateAggregateSessionLock } from '../AggregateVersionRepo/authorizeAggregateSession/validateAggregateSessionLock.js';
import { bindProjection } from '../projection/actorProjection.js';
import { validateServiceSessionLock } from '../ServiceAccessApi/authorize/authorizeServiceSession/validateServiceSessionLock/validateServiceSessionLock.js';
import { serviceActorVersionChainNameUtils } from '../ServiceActorVersionChain/serviceActorVersionChainName.js';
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
export const validateNativeAggregateActorSession = Effect.fn(
  'validateNativeAggregateActorSession',
)(function* (admission: IAggregateActorSessionAdmission) {
  const { aggregateName, aggregateVersion, aggregateSessionLock } = admission;
  const system = yield* System;
  const aggregateRelease =
    system.aggregates[aggregateName]?.releases[aggregateVersion];
  if (aggregateRelease === undefined) {
    return yield* makeZerospinError('session-websocket-admission-invalid');
  }
  const { actor } = yield* validateAggregateSessionLock({
    aggregateRelease,
    sessionName: aggregateSessionLock.sessionName,
    aggregateSessionLock,
  });
  if (!actor.claimsSchema || !actor.session) {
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
});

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
  if (!actor.claimsSchema || !actor.session) {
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

/** Only a private release binding receives the chain address from a spent ticket. */
export async function upgradeActorSession(
  request: Request,
  identity: { systemId: string; release: IOwnerRelease },
) {
  const service = 'serviceName' in identity.release;
  const path = service
    ? '/ws-service-session-commands'
    : '/ws-aggregate-session-commands';
  const url = new URL(request.url);
  const address = request.headers.get('x-zerospin-actor-chain');
  if (
    !address ||
    url.pathname !== path ||
    url.search ||
    request.headers.get('upgrade') !== 'websocket'
  ) {
    return new Response(null, { status: 404 });
  }
  let name: string;
  try {
    name = decodeURIComponent(address);
  } catch {
    return new Response(null, { status: 400 });
  }
  const key = service
    ? Effect.runSync(
        Effect.option(serviceActorVersionChainNameUtils.parseName(name)),
      )
    : Effect.runSync(
        Effect.option(aggregateActorVersionChainNameUtils.parseName(name)),
      );
  if (
    key._tag === 'None' ||
    key.value.systemId !== identity.systemId ||
    ownerReleaseKey(key.value) !== ownerReleaseKey(identity.release)
  ) {
    return new Response(null, { status: 403 });
  }
  const upgrade = new Request(request);
  upgrade.headers.delete('x-zerospin-actor-chain');
  upgrade.headers.delete('x-zerospin-owner-release');
  const local = service
    ? env.SERVICE_ACTOR_VERSION_CHAIN
    : env.AGGREGATE_ACTOR_VERSION_CHAIN;
  return local.getByName(name).fetch(upgrade);
}
