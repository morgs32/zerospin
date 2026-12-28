import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { AggregateActorChain } from '../../AggregateActorChain/AggregateActorChain.js';
import { getAggregateActorChain } from '../../AggregateActorChain/getAggregateActorChain.js';
import { requireSessionAccess } from '../../AggregateChain/requireSessionAccess.js';
import { rpcMethod, rpcRequestSchema } from '../../makeRpcApi/makeRpcApi.js';
import { sessionFailure } from '../../sessionFailure.js';
import { Initialized } from '../Initialized.js';

/** Decode the request before executing the authorized session operation. */
export const getBrowserCommands = rpcMethod({
  name: 'AggregateSessionApi.getBrowserCommands',
  schema: rpcRequestSchema(
    Schema.toType(
      Schema.mutable(
        Schema.Tuple([
          Schema.Struct({
            aggregateVersion: VersionSchema,
            afterAggregateIndex: Schema.Number.check(
              Schema.isInt(),
              Schema.isGreaterThanOrEqualTo(0),
            ),
          }),
        ]),
      ),
    ),
  ),
  parseError: {
    code: 'aggregate-session-api-arguments-invalid',
    prefix: 'AggregateSessionApi.getBrowserCommands received invalid arguments',
  },
  linked: true,
})(
  function* (args) {
    const [{ aggregateVersion, afterAggregateIndex }] = args;
    const authResults = yield* Initialized;
    if (aggregateVersion !== authResults.aggregateVersion) {
      return yield* makeZerospinError({
        code: 'aggregate-version-unavailable',
        message:
          'The requested version is not available through this capability',
      });
    }
    yield* requireSessionAccess(authResults);
    const sourceKey = {
      systemId: authResults.systemId,
      aggregateVersion,
      aggregateId: authResults.aggregateId,
      aggregateName: authResults.aggregateName,
      actorName: authResults.actorName,
      actorVersion: authResults.actorVersion,
      identity: authResults.claims.identity,
    };
    const chain: Pick<AggregateActorChain, 'readBrowserPage'> =
      yield* getAggregateActorChain({ key: sourceKey });
    const page = yield* Effect.promise(() =>
      chain.readBrowserPage({
        sourceKey,
        afterIndex: afterAggregateIndex,
        modelNames: Object.keys(authResults.aggregateSessionLock.models),
      }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    yield* requireSessionAccess(authResults);
    return {
      tip: page.ownerIndex,
      commands: page.commands.map(({ ownerIndex, ...command }) => ({
        ...command,
        aggregateIndex: ownerIndex,
      })),
    };
  },
  {
    onSuccess: success => ({ _tag: 'Success' as const, success }),
    onFailure: sessionFailure,
  },
);
