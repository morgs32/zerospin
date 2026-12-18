import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { requireSessionGrant } from '../../AggregateChain/sessionAccess.js';
import { readDevelopmentHistory } from '../../developmentHistory.js';
import { rpcMethod, rpcRequestSchema } from '../../makeRpcApi/makeRpcApi.js';
import { AggregateActorVersionRepos } from '../../repoServices/AggregateActorVersionRepos.js';
import { AggregateChains } from '../../repoServices/AggregateChains.js';
import { Initialized } from '../Initialized.js';

/** Decode the request before executing the authorized session operation. */
export const getSnapshot = rpcMethod({
  name: 'AggregateSessionApi.getSnapshot',
  schema: rpcRequestSchema(
    Schema.toType(
      Schema.mutable(
        Schema.Tuple([
          Schema.Struct({
            nodeId: Schema.NullOr(Schema.String),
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
    const [{ nodeId }] = args;
    const authResults = yield* Initialized;
    yield* requireSessionGrant(authResults);

    const aggregateVersion = authResults.aggregateVersion;
    // Recovery snapshots disclose private Node progress. A regrant can start a
    // new Node, but cannot assume the previous grant's producer identity.
    if (nodeId !== null && authResults.grantId !== undefined) {
      const chains = yield* AggregateChains;
      const chain = yield* chains.getRepo({
        key: {
          systemId: authResults.systemId,
          aggregateName: authResults.aggregateName,
          aggregateId: authResults.aggregateId,
        },
      });
      const { grantId, actorName, actorVersion, claims, sessionName } =
        authResults;
      const registered = yield* Effect.promise(() =>
        chain.registerNode({
          nodeId,
          aggregateVersion,
          sessionName,
          actorName,
          actorVersion,
          claims,
          grantId,
          create: false,
        }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      if (!registered) {
        return yield* makeZerospinError('node-producer-not-registered');
      }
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
    return yield* Effect.promise(() =>
      projectionRepo.getSnapshot({
        aggregateId: authResults.aggregateId,
        aggregateName: authResults.aggregateName,
        actorName: authResults.actorName,
        actorVersion: authResults.actorVersion,
        claims: authResults.claims,
        sessionName: authResults.sessionName,
        nodeId,
      }),
    ).pipe(
      Effect.flatMap(envelope => readRpcEnvelope(envelope)),
      Effect.flatMap(snapshot =>
        Effect.gen(function* () {
          // A removal or regrant may have committed while the projection caught up.
          yield* requireSessionGrant({
            ...authResults,
            afterAggregateIndex: snapshot.aggregateIndex,
          });
          const developmentHistory = readDevelopmentHistory(
            authResults.systemId,
          );
          return {
            ...(developmentHistory === undefined ? {} : { developmentHistory }),
            environment: env.ZEROSPIN_ENVIRONMENT,
            aggregateId: snapshot.aggregateId,
            aggregateName: snapshot.aggregateName,
            aggregateVersion: snapshot.aggregateVersion,
            actorName: snapshot.actorName,
            actorVersion: snapshot.actorVersion,
            claims: snapshot.claims,
            ...(authResults.grantId === undefined
              ? {}
              : { grantId: authResults.grantId }),
            sessionName: snapshot.sessionName,
            aggregateIndex: snapshot.aggregateIndex,

            dispositionChainHash: snapshot.dispositionChainHash,
            resolvedThrough: snapshot.resolvedThrough,
            resources: snapshot.resources.filter(resource =>
              Object.hasOwn(
                authResults.aggregateSessionLock.models,
                resource.modelName,
              ),
            ),
          };
        }),
      ),
    );
  },
  {
    onSuccess: success => ({ _tag: 'Success' as const, success }),
    onFailure: failure => ({ _tag: 'Failure' as const, failure }),
  },
);
