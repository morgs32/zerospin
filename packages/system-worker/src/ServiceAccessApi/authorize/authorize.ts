import { SessionOpenProofSchema } from '@zerospin/core/identity/SessionOpenProofSchema';
import { ServiceSessionLockSchema } from '@zerospin/core/serviceSession/ServiceSessionLockSchema';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import * as SchemaIssue from 'effect/SchemaIssue';
import { isEqual } from 'es-toolkit';

import { requireDevelopmentSystemReady } from '../../developmentHistory.js';
import { rpcMethod } from '../../makeRpcApi/makeRpcApi.js';
import { ServiceSessionApi } from '../../ServiceSessionApi/ServiceSessionApi.js';
import { ServiceSessionApiFailure } from '../../ServiceSessionApi/ServiceSessionApiFailure/ServiceSessionApiFailure.js';
import { requireServiceAccess } from '../../ServiceVersionRepo/requireServiceAccess.js';
import {
  identifyDeniedSession,
  serviceSessionIdentity,
} from '../../sessionIdentity.js';
import { verifySessionOpen } from '../../sessionOpenProof.js';
import { validateSessionAdmission } from '../../SystemRepo/sessionWebSocketTickets/validateSessionAdmission.js';
import { getInstanceSystemId } from '../../workerConfiguration/getInstanceSystemId.js';
import { Initialized } from '../Initialized.js';

import { authorizeServiceSession } from './authorizeServiceSession/authorizeServiceSession.js';

// Preserve the distinct outer-request and nested-lock refusal codes.
const RequestShape = Schema.Struct({
  sessionName: Schema.String,
  serviceSessionLock: Schema.Unknown,
  openProof: Schema.optionalKey(SessionOpenProofSchema),
  expectedClaims: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Unknown),
  ),
});

/** Validate input before admission; construct the capability after optional telemetry delivery. */
export const authorize = rpcMethod({
  name: 'ServiceAccessApi.authorize',
  schema: Schema.Struct({
    ...RequestShape.fields,
    serviceSessionLock: ServiceSessionLockSchema,
  }),
  parseError: (error, input) => {
    const outerValid = Option.isSome(
      Schema.decodeUnknownOption(RequestShape)(input, {
        onExcessProperty: 'error',
      }),
    );
    return makeZerospinError({
      code: outerValid
        ? 'service-session-lock-invalid'
        : 'service-authorization-arguments-invalid',
      message: `${outerValid ? 'Invalid service definition lock' : 'Invalid service authorization arguments'}: ${SchemaIssue.makeFormatterDefault()(error.issue)}`,
    });
  },
})(
  function* (validated) {
    const { sessionName, serviceSessionLock, expectedClaims, openProof } =
      validated;
    const access = yield* Initialized;
    const { claims } = access;
    const identity = serviceSessionIdentity(
      claims,
      serviceSessionLock.identityBindings,
    );
    if (
      expectedClaims !== undefined &&
      (!isEqual(expectedClaims.identity, identity.identity) ||
        !isEqual(expectedClaims.identityBindings, identity.identityBindings))
    ) {
      return yield* makeZerospinError({
        code: 'session-claims-mismatch',
        message: 'Expected claims do not match admitted session claims',
      });
    }
    if (
      serviceSessionLock.actorName !== access.actorName ||
      serviceSessionLock.actorVersion !== access.actorVersion
    ) {
      return yield* Effect.fail(
        makeZerospinError({ code: 'service-actor-target-mismatch' }),
      );
    }
    yield* requireDevelopmentSystemReady();
    const session = {
      ...(openProof?.initializedThrough === undefined
        ? {}
        : { initializedThrough: openProof.initializedThrough }),
      systemId: getInstanceSystemId(),
      serviceName: access.serviceName,
      serviceVersion: access.serviceVersion,
      claims,
      projection: access.projection,
      sessionName,
      serviceSessionLock,
    };
    if (openProof) {
      if (
        serviceSessionLock.sessionName !== sessionName ||
        serviceSessionLock.serviceName !== access.serviceName ||
        serviceSessionLock.serviceVersion !== access.serviceVersion ||
        !expectedClaims ||
        !(yield* Effect.promise(() => verifySessionOpen(session, openProof)))
      ) {
        return yield* makeZerospinError('session-claims-mismatch');
      }
      if (openProof.expiresAt !== null && claims.expiresAt === undefined) {
        return yield* makeZerospinError('session-access-expired');
      }
      yield* validateSessionAdmission({
        kind: 'serviceActor',
        projection: access.projection,
        nodeId: null,
        serviceName: access.serviceName,
        serviceVersion: access.serviceVersion,
        claims,
        serviceSessionLock,
      });
      yield* requireServiceAccess({ ...access, systemId: session.systemId });
      return session;
    }
    const admission = yield* authorizeServiceSession(session).pipe(
      Effect.mapError(identifyDeniedSession(claims)),
    );
    return { ...session, ...admission };
  },
  {
    onSuccess: state => new ServiceSessionApi(state),
    onFailure: failure => new ServiceSessionApiFailure(failure),
  },
);
