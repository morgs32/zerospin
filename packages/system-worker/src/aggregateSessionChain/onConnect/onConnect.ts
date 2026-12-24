import { AggregateSessionLockSchema } from '@zerospin/core/aggregateSession/AggregateSessionLockSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import type { Connection } from 'partyserver';

import { aggregateProjectionIdentity } from '../../aggregateProjection/aggregateProjectionIdentity.js';
import type { IAggregateProjectionKey } from '../../aggregateProjection/resolveAggregateProjectionView.js';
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
        Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
      )(request.headers.get('x-zerospin-claims')).pipe(Effect.result);
      if (
        Result.isFailure(decodedClaims) ||
        aggregateProjectionIdentity(decodedClaims.success) !== key.userId ||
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
