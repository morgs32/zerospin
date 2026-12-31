import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import {
  registerSessionNode,
  requireSessionAccess,
} from '../../AggregateChain/requireSessionAccess.js';
import { getAggregateVersionRepo } from '../../AggregateVersionRepo/getAggregateVersionRepo.js';
import { readDevelopmentHistory } from '../../developmentHistory.js';
import { rpcMethod, rpcRequestSchema } from '../../makeRpcApi/makeRpcApi.js';
import { AggregateActorVersionRepos } from '../../repoServices/AggregateActorVersionRepos.js';
import { sessionFailure } from '../../sessionFailure.js';
import { aggregateSessionIdentity } from '../../sessionIdentity.js';
import { Initialized } from '../Initialized.js';

/*
 * Fix the snapshot between two independent access checks.
 *
 * 1. Authorize before reading any resources.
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
    // 1 — A retained capability must still pass the current access policy.
    const [{ nodeId }] = args;
    const authResults = yield* Initialized;
    const { aggregateVersion } = authResults;
    const minimumIndex = yield* requireSessionAccess(authResults);
    const owner = {
      systemId: authResults.systemId,
      aggregateName: authResults.aggregateName,
      aggregateVersion,
      aggregateId: authResults.aggregateId,
    };
    const actor = {
      actorName: authResults.actorName,
      actorVersion: authResults.actorVersion,
      identity: authResults.claims.identity,
    };
    const request = {
      claims: authResults.claims,
      sessionName: authResults.sessionName,
      aggregateId: owner.aggregateId,
      aggregateName: owner.aggregateName,
      actorName: actor.actorName,
      actorVersion: actor.actorVersion,
    };
    // Stateless reads use the owner checkpoint and never acquire an Actor feed.
    const snapshot = yield* Effect.gen(function* () {
      if (nodeId === null) {
        const repo = yield* getAggregateVersionRepo({ key: owner });
        return yield* Effect.promise(() =>
          repo.readStatelessActorSnapshot(actor, request),
        ).pipe(Effect.flatMap(readRpcEnvelope));
      }
      const repo = yield* (yield* AggregateActorVersionRepos).getRepo({
        key: { ...owner, ...actor },
      });
      return yield* Effect.promise(() =>
        repo.getSnapshot({
          ...request,
          nodeId,
          ...(authResults.initializedThrough === undefined
            ? {}
            : { initializedThrough: authResults.initializedThrough }),
        }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
    });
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
