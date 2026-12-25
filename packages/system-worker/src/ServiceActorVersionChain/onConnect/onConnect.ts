import { ActorFactsSchema } from '@zerospin/core/contracts/CommandSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import { ServiceSessionLockSchema } from '@zerospin/core/serviceSession/ServiceSessionLockSchema';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';
import type { Connection } from 'partyserver';

import { bindProjection } from '../../projection/actorProjection.js';
import { validateServiceSessionLock } from '../../ServiceAccessApi/authorize/authorizeServiceSession/validateServiceSessionLock/validateServiceSessionLock.js';
import { requireServiceAccess } from '../../ServiceVersionRepo/requireServiceAccess.js';
import type { IServiceConnectionState } from '../connectionState.js';
import { installConnection } from '../installConnection.js';
import type { IServiceProjectionKey } from '../serviceActorVersionChainName.js';
/** Validate the complete trusted admission before retaining only its selected capabilities. */
export const onConnect = Effect.fn('ServiceActorVersionChain.onConnect')(
  function* (props: {
    connection: Connection<IServiceConnectionState>;
    request: Request;
    db: IDb;
    key: IServiceProjectionKey;
  }) {
    const { connection, request, key, db } = props;
    const serviceName = request.headers.get('x-zerospin-service-name'),
      serviceVersionHeader = request.headers.get('x-zerospin-service-version'),
      sessionName = request.headers.get('x-zerospin-session-name');
    if (
      serviceName !== key.serviceName ||
      serviceVersionHeader !== String(key.serviceVersion) ||
      sessionName === null
    ) {
      return yield* makeZerospinError('service-session-identity-invalid');
    }
    const lock = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(ServiceSessionLockSchema),
    )(request.headers.get('x-zerospin-service-session-lock'), {
      onExcessProperty: 'error',
    });
    if (
      lock.actorName !== key.actorName ||
      lock.actorVersion !== key.actorVersion ||
      lock.sessionName !== sessionName
    ) {
      return yield* makeZerospinError('service-session-lock-invalid');
    }
    const { actor } = yield* validateServiceSessionLock({
      serviceName,
      serviceVersion: key.serviceVersion,
      sessionName,
      serviceSessionLock: lock,
    });
    const claims = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(ActorFactsSchema),
    )(request.headers.get('x-zerospin-claims'), {
      onExcessProperty: 'error',
    });
    if (!actor.claimsSchema) {
      return yield* makeZerospinError('service-session-lock-invalid');
    }
    yield* Schema.decodeUnknownEffect(actor.claimsSchema)(claims, {
      onExcessProperty: 'error',
    });
    if (
      !isEqual(
        key.projection,
        yield* bindProjection({ actor, identity: claims.identity }),
      )
    ) {
      return yield* makeZerospinError('service-session-identity-invalid');
    }
    const issuedNodeId = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Schema.NullOr(Schema.NonEmptyString)),
    )(request.headers.get('x-zerospin-producer'), {
      onExcessProperty: 'error',
    });
    yield* requireServiceAccess({ ...key, claims });
    yield* installConnection({
      db,
      connection,
      lock,
      admission: {
        phase: 'awaiting-resume',
        issuedNodeId,
        claims,
        serviceName,
        serviceVersion: key.serviceVersion,
        actorName: key.actorName,
        actorVersion: key.actorVersion,
        sessionName,
      },
    });
  },
);
