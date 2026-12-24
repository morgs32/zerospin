import { AggregateSessionLockSchema } from '@zerospin/core/aggregateSession/AggregateSessionLockSchema';
import { sameSessionIdentity } from '@zerospin/core/identity/sameSessionIdentity';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import * as SchemaIssue from 'effect/SchemaIssue';

import { requireSessionAccess } from '../../AggregateChain/sessionAccess.js';
import { AggregateSessionApi } from '../../AggregateSessionApi/AggregateSessionApi.js';
import { AggregateSessionApiFailure } from '../../AggregateSessionApi/AggregateSessionApiFailure/AggregateSessionApiFailure.js';
import type { IAggregateVersionRepo } from '../../AggregateVersionRepo/types.js';
import { requireDevelopmentSystemReady } from '../../developmentHistory.js';
import { rpcMethod } from '../../makeRpcApi/makeRpcApi.js';
import { AggregateVersionRepos } from '../../repoServices/AggregateVersionRepos.js';
import { getInstanceSystemId } from '../../workerConfiguration/getInstanceSystemId.js';
import { Initialized } from '../Initialized.js';

// Preserve the distinct outer-request and nested-lock refusal codes.
const RequestShape = Schema.Struct({
  sessionName: Schema.String,
  aggregateSessionLock: Schema.Unknown,
  expectedUserId: Schema.optionalKey(Schema.NonEmptyString),
  expectedClaims: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Unknown),
  ),
});

/*
 * Check current access before issuing an Actor capability.
 * The returned capability keeps the verified identity and checked lock.
 *
 * 1. Match the request to the authenticated Actor.
 * 2. Authorize the session on the addressed Aggregate release.
 * 3. Check current access before issuing AggregateSessionApi.
 */
export const openSession = rpcMethod({
  name: 'AggregateAccessApi.openSession',
  schema: Schema.Struct({
    ...RequestShape.fields,
    aggregateSessionLock: AggregateSessionLockSchema,
  }),
  parseError: (error, input) => {
    const outerValid = Option.isSome(
      Schema.decodeUnknownOption(RequestShape)(input, {
        onExcessProperty: 'error',
      }),
    );
    return makeZerospinError({
      code: outerValid
        ? 'aggregate-session-lock-invalid'
        : 'aggregate-authorization-arguments-invalid',
      message: `${outerValid ? 'Invalid aggregate definition lock' : 'Invalid aggregate authorization arguments'}: ${SchemaIssue.makeFormatterDefault()(error.issue)}`,
    });
  },
})(
  function* (validated) {
    // 1 — Expected claims detect a changed identity. They never supply the identity.
    const {
      sessionName,
      aggregateSessionLock,
      expectedUserId,
      expectedClaims,
    } = validated;
    const access = yield* Initialized;
    const { claims, actorName, actorVersion } = access;
    if (
      (expectedUserId !== undefined &&
        (!('userId' in claims) || expectedUserId !== claims.userId)) ||
      (expectedClaims !== undefined &&
        !sameSessionIdentity(expectedClaims, claims))
    ) {
      return yield* makeZerospinError({
        code: 'session-claims-mismatch',
        message: 'Expected claims do not match authenticated session claims',
      });
    }
    if (
      aggregateSessionLock.origin.kind !== 'actor' ||
      aggregateSessionLock.origin.actorName !== actorName ||
      aggregateSessionLock.origin.actorVersion !== actorVersion
    ) {
      return yield* Effect.fail(
        makeZerospinError({
          code: 'actor-capability-mismatch',
          message:
            'Session lock differs from the authenticated Actor selection',
        }),
      );
    }

    // 2 — Keep the instance and release fixed while the Actor runs its policy.
    const { aggregateId } = claims;
    yield* requireDevelopmentSystemReady();
    const aggregateRepo = yield* (yield* AggregateVersionRepos).getRepo({
      key: {
        systemId: getInstanceSystemId(),
        aggregateId,
        aggregateName: access.aggregateName,
        aggregateVersion: access.aggregateVersion,
      },
    });
    const sessionSpec = yield* Effect.promise<
      Awaited<ReturnType<IAggregateVersionRepo['authorizeAggregateSession']>>
    >(() =>
      aggregateRepo.authorizeAggregateSession({
        sessionName,
        aggregateSessionLock,
        claims,
      }),
    ).pipe(Effect.flatMap(envelope => readRpcEnvelope(envelope)));

    // 3 — The capability retains the policy declaration, never a decision.
    const session = {
      systemId: getInstanceSystemId(),
      aggregateId,
      aggregateName: access.aggregateName,
      aggregateVersion: access.aggregateVersion,
      actorName,
      claims: sessionSpec.identityBindings
        ? { ...claims, identityBindings: sessionSpec.identityBindings }
        : claims,
      sessionAccess: sessionSpec.sessionAccess,
      actorVersion,
      aggregateSessionLock: sessionSpec.aggregateSessionLock,
      sessionName,
    };
    if (!sessionSpec.identityBindings) yield* requireSessionAccess(session);
    return session;
  },
  {
    onSuccess: state => new AggregateSessionApi(state),
    onFailure: failure => new AggregateSessionApiFailure(failure),
  },
);
