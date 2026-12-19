import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import {
  registerSessionNode,
  requireSessionGrant,
} from '../../AggregateChain/sessionAccess.js';
import { readDevelopmentHistory } from '../../developmentHistory.js';
import { rpcMethod, rpcRequestSchema } from '../../makeRpcApi/makeRpcApi.js';
import { AggregateActorVersionRepos } from '../../repoServices/AggregateActorVersionRepos.js';
import { Initialized } from '../Initialized.js';

/** Decode the request before executing the authorized session operation. */
export const getSnapshot = rpcMethod({
  name: 'AggregateSessionApi.getSnapshot',
  schema: rpcRequestSchema(
    Schema.toType(
      Schema.mutable(
        Schema.Tuple([
          Schema.Struct({
            nodeId: Schema.NullOr(Schema.NonEmptyString),
            expectedGrantId: Schema.optionalKey(Schema.NonEmptyString),
          }),
        ]),
      ),
    ),
  ),
  parseError: {
    code: 'aggregate-session-api-arguments-invalid',
    prefix: 'AggregateSessionApi.getSnapshot received invalid arguments',
  },
  linked: true,
})(
  function* (args) {
    const [{ nodeId, expectedGrantId }] = args;
    const authResults = yield* Initialized;
    const { aggregateVersion, grantId } = authResults;
    if (expectedGrantId !== undefined && expectedGrantId !== grantId) {
      return yield* makeZerospinError('session-access-revoked');
    }
    const actorRepos = yield* AggregateActorVersionRepos;
    const projectionRepo = yield* actorRepos.getRepo({
      key: {
        systemId: authResults.systemId,
        aggregateVersion,
        aggregateId: authResults.aggregateId,
        aggregateName: authResults.aggregateName,
        actorName: authResults.actorName,
        actorVersion: authResults.actorVersion,
        userId: authResults.claims.userId,
      },
    });
    const snapshot = yield* Effect.promise(() =>
      projectionRepo.getSnapshot({
        aggregateId: authResults.aggregateId,
        aggregateName: authResults.aggregateName,
        actorName: authResults.actorName,
        actorVersion: authResults.actorVersion,
        claims: authResults.claims,
        sessionName: authResults.sessionName,
        nodeId,
      }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    // Check after publication. A fresh Node cannot resume from a cursor
    // until AggregateChain has recorded this grant's snapshot binding.
    if (nodeId !== null && grantId !== undefined) {
      const registered = yield* registerSessionNode({
        session: authResults,
        node: {
          nodeId,
          aggregateIndex: snapshot.aggregateIndex,
          create: expectedGrantId !== undefined,
        },
      });
      if (!registered) {
        return yield* makeZerospinError('node-producer-not-registered');
      }
    } else {
      yield* requireSessionGrant({
        ...authResults,
        afterAggregateIndex: snapshot.aggregateIndex,
      });
    }
    const developmentHistory = readDevelopmentHistory(authResults.systemId);
    return {
      ...snapshot,
      ...(developmentHistory === undefined ? {} : { developmentHistory }),
      environment: env.ZEROSPIN_ENVIRONMENT,
      ...(grantId === undefined ? {} : { grantId }),
      resources: snapshot.resources.filter(resource =>
        Object.hasOwn(
          authResults.aggregateSessionLock.models,
          resource.modelName,
        ),
      ),
    };
  },
  {
    onSuccess: success => ({ _tag: 'Success' as const, success }),
    onFailure: failure => ({ _tag: 'Failure' as const, failure }),
  },
);
