import { AggregateSessionLockSchema } from '@zerospin/core/aggregateSession/AggregateSessionLockSchema';
import { AggregateActorFactsSchema } from '@zerospin/core/aggregateSession/sessionIdentityBindings';
import type { IDb } from '@zerospin/core/drizzle/types';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';
import type { Connection } from 'partyserver';

import type { IAggregateProjectionKey } from '../../aggregateProjection/resolveAggregateProjectionView.js';
import { matchesProjection } from '../../projection/actorProjection.js';
import type { IAggregateSessionConnectionState } from '../connectionState.js';
import { disposeConnection } from '../disposeConnection.js';
import { installConnection } from '../installConnection.js';

/** Decode forwarded admission, validate its exact owner, and install the awaiting-resume attachment. */
export const onConnect = Effect.fn('AggregateSessionChain.onConnect')(
  function (props: {
    connection: Connection<IAggregateSessionConnectionState>;
    request: Request;
    db: IDb;
    key: Extract<IAggregateProjectionKey, { actorName: string }>;
  }) {
    const { connection, db, key, request } = props;
    const refuse = (reason: string) =>
      disposeConnection({ db, key, connection, code: 4004, reason });
    return Effect.gen(function* () {
      const aggregateSessionLockResult = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(AggregateSessionLockSchema),
      )(request.headers.get('x-zerospin-aggregate-session-lock'), {
        onExcessProperty: 'error',
      }).pipe(Effect.result);
      if (Result.isFailure(aggregateSessionLockResult)) {
        refuse('aggregate-session-lock-invalid');
        return;
      }
      const nodeIdentityResult = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.NullOr(Schema.NonEmptyString)),
      )(request.headers.get('x-zerospin-producer')).pipe(Effect.result);
      if (Result.isFailure(nodeIdentityResult)) {
        refuse('session-identity-invalid');
        return;
      }
      const lock = aggregateSessionLockResult.success;
      if (
        lock.origin.kind !== 'actor' ||
        lock.origin.actorName !== key.actorName ||
        lock.origin.actorVersion !== key.actorVersion
      ) {
        refuse('actor-capability-mismatch');
        return;
      }
      const decodedClaims = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(AggregateActorFactsSchema),
      )(request.headers.get('x-zerospin-claims'), {
        onExcessProperty: 'error',
      }).pipe(Effect.result);
      if (
        Result.isFailure(decodedClaims) ||
        !isEqual(decodedClaims.success.projection, key.projection) ||
        !matchesProjection(key.projection, decodedClaims.success.identity) ||
        decodedClaims.success.aggregateId !== key.aggregateId
      ) {
        refuse('session-identity-invalid');
        return;
      }
      yield* installConnection({
        db,
        key,
        connection,
        lock,
        admission: {
          phase: 'awaiting-resume',
          claims: decodedClaims.success,
          issuedNodeId: nodeIdentityResult.success,
          aggregateVersion: key.aggregateVersion,
          aggregateId: key.aggregateId,
          aggregateName: key.aggregateName,
          sessionName: lock.sessionName,
        },
      });
    }).pipe(
      Effect.onExit(exit =>
        Exit.isFailure(exit)
          ? Effect.sync(() =>
              disposeConnection({
                db,
                key,
                connection,
                code: 1011,
                reason: 'aggregate-session-installation-failed',
              }),
            )
          : Effect.void,
      ),
    );
  },
);
