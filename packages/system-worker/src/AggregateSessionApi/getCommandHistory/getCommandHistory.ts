import { HistoryRequestSchema } from '@zerospin/core/commandHistory/CommandHistorySchema';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { getAggregateActorCommandChain } from '../../AggregateActorCommandChain/getAggregateActorCommandChain.js';
import { requireSessionAccess } from '../../AggregateChain/requireSessionAccess.js';
import { rpcMethod, rpcRequestSchema } from '../../makeRpcApi/makeRpcApi.js';
import { sessionFailure } from '../../sessionFailure.js';
import { Initialized } from '../Initialized.js';

/** Session authority selects the private history, including every older page. */
export const getCommandHistory = rpcMethod({
  name: 'AggregateSessionApi.getCommandHistory',
  schema: rpcRequestSchema(
    Schema.mutable(Schema.Tuple([HistoryRequestSchema])),
  ),
  parseError: {
    code: 'aggregate-session-api-arguments-invalid',
    prefix: 'AggregateSessionApi.getCommandHistory received invalid arguments',
  },
  linked: true,
})(
  function* ([request]) {
    const session = yield* Initialized;
    const check = requireSessionAccess(session);
    yield* check;
    const chain = yield* getAggregateActorCommandChain({
      key: {
        systemId: session.systemId,
        aggregateName: session.aggregateName,
        aggregateId: session.aggregateId,
        actorName: session.actorName,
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
