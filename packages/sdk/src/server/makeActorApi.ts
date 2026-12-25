import '@zerospin/server-only';
import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { bindCredentialActors } from '@zerospin/core/systemApi/bindActors';
import type { IActorGatewayRpc } from '@zerospin/core/systemApi/IActorGatewayRpc';
import { getApi } from '@zerospin/core/utils/getApi/getApi';
import * as Effect from 'effect/Effect';

import { commandReply, commandRequest } from './directCommand.js';

export function makeActorApi(props: { url: string }) {
  const { url } = props;
  const rpc = Effect.gen(function* () {
    const request = yield* commandRequest(url);
    return yield* getApi<IActorGatewayRpc>(request)(gateway => gateway);
  });
  return {
    getAggregateApi<R extends IAnyAggregateRelease>(
      release: R,
      aggregateId: string,
    ) {
      const address = {
        aggregateName: release.name,
        aggregateVersion: release.version,
        aggregateId,
      };
      return {
        actors: bindCredentialActors<R['actors']>(release.actors, command =>
          commandReply(
            Effect.flatMap(rpc, gateway =>
              gateway.executeAggregateActorCommand({ ...address, ...command }),
            ),
          ),
        ),
      };
    },
    getServiceApi<R extends IAnyServiceRelease>(release: R) {
      const address = {
        serviceName: release.name,
        serviceVersion: release.version,
      };
      return {
        actors: bindCredentialActors<R['actors']>(release.actors, command =>
          commandReply(
            Effect.flatMap(rpc, gateway =>
              gateway.executeServiceActorCommand({ ...address, ...command }),
            ),
          ),
        ),
      };
    },
  };
}
