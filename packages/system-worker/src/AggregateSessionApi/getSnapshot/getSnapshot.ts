import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import {
  registerSessionNode,
  requireSessionAccess,
} from '../../AggregateChain/requireSessionAccess.js';
import { readDevelopmentHistory } from '../../developmentHistory.js';
import { rpcMethod, rpcRequestSchema } from '../../makeRpcApi/makeRpcApi.js';
import { AggregateActorVersionRepos } from '../../repoServices/AggregateActorVersionRepos.js';
import { sessionFailure } from '../../sessionFailure.js';
import { aggregateSessionIdentity } from '../../sessionIdentity.js';
import { Initialized } from '../Initialized.js';

/*
 * Fix the snapshot between two independent access checks.
 *
 * 1. Authorize before starting Actor enrollment.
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
    // 1 — Opening the projection can enroll this user, even on a retained capability.
    const [{ nodeId }] = args;
    const authResults = yield* Initialized;
    const { aggregateVersion } = authResults;
    const minimumIndex = yield* requireSessionAccess(authResults);
    const actorRepos = yield* AggregateActorVersionRepos;
    const projectionRepo = yield* actorRepos.getRepo({
      key: {
        systemId: authResults.systemId,
        aggregateVersion,
        aggregateId: authResults.aggregateId,
        aggregateName: authResults.aggregateName,
        actorName: authResults.actorName,
        actorVersion: authResults.actorVersion,
        identity: authResults.claims.identity,
      },
    });

    // 2 — Publication may await another Repo. Check the fixed result afterward.
    const snapshot = yield* Effect.promise(() =>
      projectionRepo.getSnapshot({
        aggregateId: authResults.aggregateId,
        aggregateName: authResults.aggregateName,
        actorName: authResults.actorName,
        actorVersion: authResults.actorVersion,
        claims: authResults.claims,
        sessionName: authResults.sessionName,
        nodeId,
        ...(authResults.initializedThrough === undefined
          ? {}
          : { initializedThrough: authResults.initializedThrough }),
      }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    if (
      snapshot.aggregateIndex <
      Math.max(minimumIndex, authResults.initializedThrough ?? 0)
    ) {
      return yield* makeZerospinError('actor-initializing');
    }
    if (nodeId !== null) {
      // Registration checks current access and binds the Node before its first push.
      yield* registerSessionNode({
        session: authResults,
        node: { nodeId, create: true },
      });
    } else {
      yield* requireSessionAccess(authResults);
    }

    // 3 — Sessions sharing an Actor projection can select different model subsets.
    const developmentHistory = readDevelopmentHistory(authResults.systemId);
    return {
      ...snapshot,
      claims: aggregateSessionIdentity(authResults.claims),
      ...(developmentHistory === undefined ? {} : { developmentHistory }),
      environment: env.ZEROSPIN_ENVIRONMENT,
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
    onFailure: sessionFailure,
  },
);
