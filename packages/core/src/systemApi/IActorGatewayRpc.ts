import type { IZerospinErrorJson } from '@zerospin/error';
import { TraceContextSchema, type ILinkedRpcEnvelope } from '@zerospin/logger';
import type { RpcTarget } from 'capnweb';
import * as Schema from 'effect/Schema';

import type { ICommandOutcome } from '../contracts/CommandOutcomeSchema.ts';
import {
  CredentialAggregateCommandSchema,
  CredentialServiceCommandSchema,
} from '../contracts/CommandSchema.ts';

/** Reject asserted facts beside the arguments as well as inside a credential-only command. */
function actorCommandRequest<S extends Schema.Top>(command: S) {
  return Schema.Struct({
    args: Schema.mutable(Schema.Tuple([command])),
    traceContext: Schema.NullOr(TraceContextSchema),
  });
}

export const AggregateActorCommandRequest = actorCommandRequest(
  CredentialAggregateCommandSchema,
);
export const ServiceActorCommandRequest = actorCommandRequest(
  CredentialServiceCommandSchema,
);

/** Each public call authenticates credentials on the addressed release. */
export interface IActorGatewayRpc extends RpcTarget {
  executeAggregateActorCommand(
    request: typeof AggregateActorCommandRequest.Encoded,
  ): Promise<ILinkedRpcEnvelope<ICommandOutcome, IZerospinErrorJson>>;
  executeServiceActorCommand(
    request: typeof ServiceActorCommandRequest.Encoded,
  ): Promise<ILinkedRpcEnvelope<ICommandOutcome, IZerospinErrorJson>>;
}
