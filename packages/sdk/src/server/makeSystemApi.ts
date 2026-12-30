import '@zerospin/server-only';
import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import type { IReleaseApi } from '@zerospin/core/declaration/releaseApi';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { bindActors } from '@zerospin/core/systemApi/bindActors';
import { bindSystemCommands } from '@zerospin/core/systemApi/bindSystemCommands';
import type { IReleaseApiGatewayRpc } from '@zerospin/core/systemApi/IReleaseApiGatewayRpc';
import type { IReleaseApiRpc } from '@zerospin/core/systemApi/IReleaseApiRpc';
import type { ISystemGatewayRpc } from '@zerospin/core/systemApi/ISystemGatewayRpc';
import { getApi } from '@zerospin/core/utils/getApi/getApi';
import {
  newSyncRpcSession,
  type ISyncTargetApi,
} from '@zerospin/core/utils/getApi/newSyncRpcSession/newSyncRpcSession';
import { prepareSystemAggregateCommand } from '@zerospin/core/utils/getSystemApi/prepareSystemAggregateCommand';
import { prepareSystemServiceCommand } from '@zerospin/core/utils/getSystemApi/prepareSystemServiceCommand';
import {
  makeZerospinError,
  mapParseError,
  type IAnyError,
  type IResult,
} from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import { commandReply, commandRequest } from './directCommand.js';

const QueryReply = Schema.Struct({
  result: Schema.Union([
    Schema.Struct({ _tag: Schema.Literal('Success'), success: Schema.Unknown }),
    Schema.Struct({ _tag: Schema.Literal('Failure'), failure: Schema.Unknown }),
  ]),
});

type IQueries<API extends IReleaseApi> = {
  readonly [K in keyof API]: (
    input: API[K]['input']['Encoded'],
  ) => Effect.Effect<
    IResult<
      Effect.Success<ReturnType<API[K]['execute']>>,
      Effect.Error<ReturnType<API[K]['execute']>>
    >,
    IAnyError
  >;
};
type IGatewaySession = ReturnType<
  typeof newSyncRpcSession<IReleaseApiGatewayRpc>
>;

function bindQueries<API extends IReleaseApi>(
  url: string,
  api: API,
  select: (gateway: IGatewaySession) => ISyncTargetApi<IReleaseApiRpc>,
): IQueries<API>;
function bindQueries(
  url: string,
  api: IReleaseApi,
  select: (gateway: IGatewaySession) => ISyncTargetApi<IReleaseApiRpc>,
): unknown {
  return mapValues(
    api,
    (_method, name) => (input: unknown) =>
      Effect.tryPromise({
        try: async signal => {
          using gateway = newSyncRpcSession<IReleaseApiGatewayRpc>(
            new Request(url, { signal }),
          );
          return await select(gateway)[name]!(input);
        },
        catch: cause =>
          makeZerospinError({
            code: 'release-query-failed',
            message:
              cause instanceof Error ? cause.message : 'Release query failed',
          }),
      }).pipe(
        Effect.flatMap(reply =>
          Schema.decodeUnknownEffect(QueryReply)(reply, {
            onExcessProperty: 'error',
          }).pipe(
            mapParseError({
              code: 'release-query-response-invalid',
              prefix: 'Invalid named query reply',
            }),
          ),
        ),
        Effect.map(reply => reply.result),
        Effect.withSpan('SystemApi.queries.' + name),
      ),
  );
}

export function makeSystemApi(props: { url: string; secretKey: string }) {
  const { url, secretKey } = props;
  const rpc = Effect.gen(function* () {
    const request = yield* commandRequest(url);
    return yield* getApi<ISystemGatewayRpc>(request)(gateway =>
      gateway.getSystemApi({ zerospinSecretKey: secretKey }),
    );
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
        ...bindSystemCommands<R['contracts']>(
          release.contracts,
          (contractName, payload) =>
            Effect.flatMap(
              prepareSystemAggregateCommand<IAnyAggregateRelease, string>(
                release,
                {
                  aggregateId,
                  contractName,
                  payload,
                },
              ),
              command =>
                commandReply(
                  Effect.flatMap(rpc, api =>
                    api.executeSystemAggregateCommand({ command }),
                  ),
                ),
            ).pipe(
              Effect.withSpan('SystemApi.' + release.name + '.' + contractName),
            ),
        ),
        actors: bindActors<R['actors']>(release.actors, command =>
          commandReply(
            Effect.flatMap(rpc, api =>
              api.executeSystemAggregateCommand({
                command: { ...address, ...command },
              }),
            ),
          ),
        ),
        queries: bindQueries<R['api']>(url, release.api, gateway =>
          gateway.getAggregateApi({ zerospinSecretKey: secretKey, ...address }),
        ),
      };
    },
    getServiceApi<R extends IAnyServiceRelease>(release: R) {
      const address = {
        serviceName: release.name,
        serviceVersion: release.version,
      };
      return {
        ...bindSystemCommands<R['contracts']>(
          release.contracts,
          (contractName, payload) =>
            Effect.flatMap(
              prepareSystemServiceCommand<IAnyServiceRelease, string>(release, {
                contractName,
                payload,
              }),
              command =>
                commandReply(
                  Effect.flatMap(rpc, api =>
                    api.executeServiceCommand({ command }),
                  ),
                ),
            ).pipe(
              Effect.withSpan('SystemApi.' + release.name + '.' + contractName),
            ),
        ),
        actors: bindActors<R['actors']>(release.actors, command =>
          commandReply(
            Effect.flatMap(rpc, api =>
              api.executeServiceCommand({
                command: { ...address, ...command },
              }),
            ),
          ),
        ),
        queries: bindQueries<R['api']>(url, release.api, gateway =>
          gateway.getServiceApi({ zerospinSecretKey: secretKey, ...address }),
        ),
      };
    },
  };
}
