import { AggregateActorCommandRequest } from '@zerospin/core/systemApi/IActorGatewayRpc';
import { makeZerospinError } from '@zerospin/error';

import { executeSystemAggregateCommand } from '../../executeSystemAggregateCommand/executeSystemAggregateCommand.js';
import { rpcMethod } from '../../makeRpcApi/makeRpcApi.js';
import { authenticateAggregateActor } from '../../ownerOperations/authenticateActor.js';
import { bindDirectPayload } from '../../ownerOperations/bindDirectPayload.js';
import { getInstanceSystemId } from '../../workerConfiguration/getInstanceSystemId.js';
import { GatewayRequest } from '../GatewayRequest.js';

export const executeAggregateActorCommand = rpcMethod({
  name: 'GatewayApi.executeAggregateActorCommand',
  schema: AggregateActorCommandRequest,
  parseError: () => makeZerospinError('aggregate-actor-command-invalid'),
  linked: true,
})(
  function* (request) {
    const {
      args: [{ credentials, ...submission }],
    } = request;
    const {
      aggregateName,
      aggregateVersion,
      aggregateId,
      actorName,
      actorVersion,
    } = submission;
    const { identity, claims, expiresAt } = yield* authenticateAggregateActor({
      aggregateName,
      aggregateVersion,
      actorName,
      actorVersion,
      request: { aggregateId, credentials },
    });
    const command = {
      ...submission,
      origin: 'direct' as const,
      claims: {
        identity,
        claims,
        ...(expiresAt === undefined ? {} : { expiresAt }),
      },
    };
    return yield* executeSystemAggregateCommand({
      systemId: getInstanceSystemId(),
      callerSignal: (yield* GatewayRequest).signal,
      command: { ...command, payload: yield* bindDirectPayload(command) },
    });
  },
  {
    onSuccess: success => ({ _tag: 'Success' as const, success }),
    onFailure: failure => ({ _tag: 'Failure' as const, failure }),
  },
);
