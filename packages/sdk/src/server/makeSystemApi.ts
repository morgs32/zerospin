import '@zerospin/server-only';
import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import {
  CommandOutcomeSchema,
  type ICommandOutcome,
} from '@zerospin/core/contracts/CommandOutcomeSchema';
import type { IReleaseApi } from '@zerospin/core/declaration/releaseApi';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { bindActors } from '@zerospin/core/systemApi/bindActors';
import type { IReleaseApiGatewayRpc } from '@zerospin/core/systemApi/IReleaseApiGatewayRpc';
import type { IReleaseApiRpc } from '@zerospin/core/systemApi/IReleaseApiRpc';
import type { ISystemGatewayRpc } from '@zerospin/core/systemApi/ISystemGatewayRpc';
import { getApi, type IApiFailure } from '@zerospin/core/utils/getApi/getApi';
import {
  newSyncRpcSession,
  type ISyncTargetApi,
} from '@zerospin/core/utils/getApi/newSyncRpcSession/newSyncRpcSession';
import {
  makeZerospinError,
  mapParseError,
  type IAnyError,
  type IResult,
} from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import type * as Scope from 'effect/Scope';
import { mapValues } from 'es-toolkit';

const isOutcome = Schema.is(Schema.toType(CommandOutcomeSchema));
const uncertain = () =>
  makeZerospinError({
    code: 'command-admission-uncertain',
    message:
      'No reliable command reply. The Chain may have admitted this invocation.',
  });

/** Once the batch has been sent, a broken connection cannot prove refusal. Never resubmit here. */
function commandReply(
  reply: Effect.Effect<ICommandOutcome, IApiFailure | IAnyError, Scope.Scope>,
) {
  return reply.pipe(
    Effect.scoped,
    Effect.catchDefect(() => Effect.fail(uncertain())),
    Effect.mapError(error =>
      error.code === 'rpc-invocation-failed' ||
      error.code === 'rpc-invalid-response' ||
      error.code === 'rpc-envelope-invalid'
        ? uncertain()
        : error,
    ),
    Effect.flatMap(outcome =>
      isOutcome(outcome) ? Effect.succeed(outcome) : Effect.fail(uncertain()),
    ),
  );
}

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
  // Disposing a Cap'n Web batch alone cannot cancel an HTTP request already in flight.
  // Give each invocation its own signal so interruption releases only its Chain waiter.
  const rpc = Effect.gen(function* () {
    const controller = yield* Effect.acquireRelease(
      Effect.sync(() => new AbortController()),
      controller => Effect.sync(() => controller.abort()),
    );
    const request = yield* Effect.try({
      try: () => new Request(url, { signal: controller.signal }),
      catch: () => makeZerospinError('rpc-selection-failed'),
    });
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
