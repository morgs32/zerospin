import '@zerospin/server-only';
import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import type { IReleaseApi } from '@zerospin/core/declaration/releaseApi';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import type { IReleaseApiGatewayRpc } from '@zerospin/core/systemApi/IReleaseApiGatewayRpc';
import type { IReleaseApiRpc } from '@zerospin/core/systemApi/IReleaseApiRpc';
import {
  newSyncRpcSession,
  type ISyncTargetApi,
} from '@zerospin/core/utils/getApi/newSyncRpcSession/newSyncRpcSession';
import type { IZerospinErrorJson, IZerospinOutcome } from '@zerospin/error';
import type * as Effect from 'effect/Effect';
import { mapValues } from 'es-toolkit';

type IServerReleaseApi<API extends IReleaseApi> = {
  readonly [K in keyof API]: (
    input: API[K]['input']['Encoded'],
  ) => Promise<
    IZerospinOutcome<
      Effect.Success<ReturnType<API[K]['execute']>>,
      Effect.Error<ReturnType<API[K]['execute']>> | IZerospinErrorJson
    >
  >;
};
type IGatewaySession = ReturnType<
  typeof newSyncRpcSession<IReleaseApiGatewayRpc>
>;

function bindReleaseApi<API extends IReleaseApi>(
  url: string,
  api: API,
  select: (gateway: IGatewaySession) => ISyncTargetApi<IReleaseApiRpc>,
): IServerReleaseApi<API>;
function bindReleaseApi(
  url: string,
  api: IReleaseApi,
  select: (gateway: IGatewaySession) => ISyncTargetApi<IReleaseApiRpc>,
): unknown {
  return mapValues(api, (_method, name) => async (input: unknown) => {
    using gateway = newSyncRpcSession<IReleaseApiGatewayRpc>(url);
    return await select(gateway)[name]!(input);
  });
}

export function createServerClient({
  url,
  secretKey,
}: {
  url: string;
  secretKey: string;
}) {
  return {
    getAggregateApi<R extends IAnyAggregateRelease>(
      release: R,
      aggregateId: string,
    ): IServerReleaseApi<R['api']> {
      return bindReleaseApi(url, release.api, gateway =>
        gateway.getAggregateApi({
          zerospinSecretKey: secretKey,
          aggregateName: release.name,
          aggregateVersion: release.version,
          aggregateId,
        }),
      );
    },
    getServiceApi<R extends IAnyServiceRelease>(
      release: R,
    ): IServerReleaseApi<R['api']> {
      return bindReleaseApi(url, release.api, gateway =>
        gateway.getServiceApi({
          zerospinSecretKey: secretKey,
          serviceName: release.name,
          serviceVersion: release.version,
        }),
      );
    },
  };
}
