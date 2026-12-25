import { ServiceActorCommandRequest } from '@zerospin/core/systemApi/IActorGatewayRpc';
import { makeZerospinError } from '@zerospin/error';

import { executeDirectServiceCommand } from '../../executeDirectServiceCommand/executeDirectServiceCommand.js';
import { findExecutableOwnerSpec } from '../../getSystemSpec/getSystemSpec.js';
import { rpcMethod } from '../../makeRpcApi/makeRpcApi.js';
import { authenticateServiceActor } from '../../ownerOperations/authenticateActor.js';
import { bindDirectPayload } from '../../ownerOperations/bindDirectPayload.js';
import { getInstanceSystemId } from '../../workerConfiguration/getInstanceSystemId.js';
import { GatewayRequest } from '../GatewayRequest.js';

export const executeServiceActorCommand = rpcMethod({
  name: 'GatewayApi.executeServiceActorCommand',
  schema: ServiceActorCommandRequest,
  parseError: () => makeZerospinError('service-actor-command-invalid'),
  linked: true,
})(
  function* (request) {
    const {
      args: [{ credentials, ...submission }],
    } = request;
    const { serviceName, serviceVersion, actorName, actorVersion } = submission;
    const release = { serviceName, serviceVersion };
    if ((yield* findExecutableOwnerSpec(release)) === null) {
      return yield* makeZerospinError('identity-service-unavailable');
    }
    const { claims } = yield* authenticateServiceActor({
      ...release,
      actorName,
      actorVersion,
      request: { credentials },
    });
    const command = { ...submission, origin: 'direct' as const, claims };
    return yield* executeDirectServiceCommand({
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
