import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { rpcMethod, rpcRequestSchema } from '../../makeRpcApi/makeRpcApi.js';
import { getServiceActorChain } from '../../ServiceActorChain/getServiceActorChain.js';
import type { ServiceActorChain } from '../../ServiceActorChain/ServiceActorChain.js';
import { requireServiceAccess } from '../../ServiceVersionRepo/requireServiceAccess.js';
import { sessionFailure } from '../../sessionFailure.js';
import { Initialized } from '../Initialized.js';

/** Decode the request before executing the authorized session operation. */
export const getBrowserCommands = rpcMethod({
  name: 'ServiceSessionApi.getBrowserCommands',
  schema: rpcRequestSchema(
    Schema.toType(
      Schema.mutable(
        Schema.Tuple([
          Schema.Struct({
            serviceVersion: VersionSchema,
            afterServiceIndex: Schema.Number.check(
              Schema.isInt(),
              Schema.isBetween({
                minimum: 0,
                maximum: Number.MAX_SAFE_INTEGER,
              }),
            ),
          }),
        ]),
      ),
    ),
  ),
  parseError: {
    code: 'service-session-api-arguments-invalid',
    prefix: 'ServiceSessionApi.getBrowserCommands received invalid arguments',
  },
  linked: true,
})(
  function* (args) {
    const [{ serviceVersion, afterServiceIndex }] = args;
    const authResults = yield* Initialized;
    if (serviceVersion !== authResults.serviceVersion) {
      return yield* makeZerospinError({
        code: 'service-version-unavailable',
        message:
          'The requested version is not available through this capability',
      });
    }
    const check = requireServiceAccess({
      ...authResults,
      ...authResults.serviceSessionLock,
    });
    yield* check;
    const sourceKey = {
      systemId: authResults.systemId,
      serviceName: authResults.serviceName,
      serviceVersion,
      actorName: authResults.serviceSessionLock.actorName,
      actorVersion: authResults.serviceSessionLock.actorVersion,
      identity: authResults.claims.identity,
    };
    const chain: Pick<ServiceActorChain, 'readBrowserPage'> =
      yield* getServiceActorChain({ key: sourceKey });
    const page = yield* Effect.promise(() =>
      chain.readBrowserPage({
        sourceKey,
        afterIndex: afterServiceIndex,
        modelNames: Object.keys(authResults.serviceSessionLock.models),
      }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    yield* check;
    return {
      serviceIndex: page.ownerIndex,
      dispositionChainHash: page.dispositionChainHash,
      commands: page.commands.map(({ ownerIndex, ...command }) => ({
        ...command,
        serviceIndex: ownerIndex,
      })),
    };
  },
  {
    onSuccess: success => ({ _tag: 'Success' as const, success }),
    onFailure: sessionFailure,
  },
);
