import { HistoryRequestSchema } from '@zerospin/core/commandHistory/CommandHistorySchema';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { rpcMethod, rpcRequestSchema } from '../../makeRpcApi/makeRpcApi.js';
import { getServiceActorCommandChain } from '../../ServiceActorCommandChain/getServiceActorCommandChain.js';
import { requireServiceAccess } from '../../ServiceVersionRepo/requireServiceAccess.js';
import { sessionFailure } from '../../sessionFailure.js';
import { Initialized } from '../Initialized.js';

/** Session authority selects the private history, including every older page. */
export const getCommandHistory = rpcMethod({
  name: 'ServiceSessionApi.getCommandHistory',
  schema: rpcRequestSchema(
    Schema.mutable(Schema.Tuple([HistoryRequestSchema])),
  ),
  parseError: {
    code: 'service-session-api-arguments-invalid',
    prefix: 'ServiceSessionApi.getCommandHistory received invalid arguments',
  },
  linked: true,
})(
  function* ([request]) {
    const session = yield* Initialized;
    const check = requireServiceAccess({
      ...session,
      ...session.serviceSessionLock,
    });
    yield* check;
    const chain = yield* getServiceActorCommandChain({
      key: {
        systemId: session.systemId,
        serviceName: session.serviceName,
        actorName: session.serviceSessionLock.actorName,
        identity: session.claims.identity,
      },
    });
    const page = yield* Effect.promise(() => chain.readPage(request)).pipe(
      Effect.flatMap(readRpcEnvelope),
    );
    // The policy or deadline can change while an Archive page is in flight.
    yield* check;
    return page;
  },
  {
    onSuccess: success => ({ _tag: 'Success' as const, success }),
    onFailure: sessionFailure,
  },
);
