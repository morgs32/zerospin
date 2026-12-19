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

/*
 * A protected Node can begin replay only after AggregateChain binds its
 * snapshot to the current grant.
 *
 * 1. Match the expected grant and address the Actor projection.
 * 2. Capture the snapshot and recheck access at its checkpoint.
 * 3. Expose only models in the admitted session lock.
 */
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

    // 1 — Do not silently attach an old Node to a replacement grant.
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

    // 2 — Publication may await another Repo. Check the grant again afterward.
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
    // Only an explicit matching grant may establish a new producer binding.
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

    // 3 — Sessions sharing an Actor projection can select different model subsets.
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
