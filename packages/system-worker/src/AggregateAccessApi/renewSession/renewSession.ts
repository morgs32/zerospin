import { AggregateSessionLockSchema } from '@zerospin/core/aggregateSession/AggregateSessionLockSchema';
import { AggregateSessionOpenProofSchema } from '@zerospin/core/aggregateSession/sessionIdentityBindings';
import { sameSessionIdentity } from '@zerospin/core/identity/sameSessionIdentity';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual, pick } from 'es-toolkit';

import { requireSessionAccess } from '../../AggregateChain/sessionAccess.js';
import { AggregateSessionApi } from '../../AggregateSessionApi/AggregateSessionApi.js';
import { AggregateSessionApiFailure } from '../../AggregateSessionApi/AggregateSessionApiFailure/AggregateSessionApiFailure.js';
import { verifySessionOpen } from '../../AggregateSessionApi/sessionOpenProof.js';
import { requireDevelopmentSystemReady } from '../../developmentHistory.js';
import { rpcMethod } from '../../makeRpcApi/makeRpcApi.js';
import { validateSessionAdmission } from '../../SystemRepo/sessionWebSocketTickets/validateSessionAdmission.js';
import { getInstanceSystemId } from '../../workerConfiguration/getInstanceSystemId.js';
import { Initialized } from '../Initialized.js';

/** Recheck the running release and current authority without entering Actor provisioning. */
export const renewSession = rpcMethod({
  name: 'AggregateAccessApi.renewSession',
  schema: Schema.Struct({
    sessionName: Schema.String,
    aggregateSessionLock: AggregateSessionLockSchema,
    expectedClaims: Schema.Record(Schema.String, Schema.Unknown),
    openProof: AggregateSessionOpenProofSchema,
  }),
  parseError: {
    code: 'aggregate-authorization-arguments-invalid',
    prefix: 'Invalid Aggregate session renewal',
  },
})(
  function* (request) {
    const { sessionName, aggregateSessionLock, expectedClaims, openProof } =
      request;
    const access = yield* Initialized;
    const { actorName, actorVersion, claims } = access;
    const { origin } = aggregateSessionLock;
    if (
      origin.actorName !== actorName ||
      origin.actorVersion !== actorVersion ||
      aggregateSessionLock.sessionName !== sessionName
    ) {
      return yield* makeZerospinError('actor-capability-mismatch');
    }
    if ('userId' in claims || !sameSessionIdentity(expectedClaims, claims)) {
      return yield* makeZerospinError('session-claims-mismatch');
    }

    // Only authenticate supplies the new policy inputs and the Actor's grants.
    const identityBindings = pick(
      claims.identityBindings,
      Object.keys(aggregateSessionLock.contracts),
    );
    const session = {
      ...access,
      systemId: getInstanceSystemId(),
      aggregateId: claims.aggregateId,
      sessionName,
      aggregateSessionLock,
      claims: { ...claims, identityBindings },
      sessionAccess: true,
    };
    if (
      !isEqual(expectedClaims.identityBindings, identityBindings) ||
      !(yield* Effect.promise(() => verifySessionOpen(session, openProof)))
    ) {
      return yield* makeZerospinError('session-claims-mismatch');
    }

    // A still-valid credential may fetch the baseline. After expiry, the
    // current-time checks require a later deadline from the Actor.
    if (openProof.expiresAt !== null && claims.expiresAt === undefined) {
      return yield* makeZerospinError('session-access-expired');
    }
    yield* requireDevelopmentSystemReady();
    yield* validateSessionAdmission({
      kind: 'aggregateActor',
      nodeId: null,
      aggregateName: session.aggregateName,
      aggregateVersion: session.aggregateVersion,
      aggregateId: session.aggregateId,
      aggregateSessionLock,
      claims: session.claims,
    });
    yield* requireSessionAccess(session);
    return session;
  },
  {
    onSuccess: state => new AggregateSessionApi(state),
    onFailure: failure => new AggregateSessionApiFailure(failure),
  },
);
