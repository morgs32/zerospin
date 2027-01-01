import { RoutePattern } from '@remix-run/route-pattern';
import { makeAggregateSession } from '@zerospin/core/aggregateSession/make/makeAggregateSession';
import type {
  IAggregateSession,
  IAggregateSessionDefinition,
  IStandaloneAggregateSessionDefinition,
} from '@zerospin/core/aggregateSession/types';
import { assertValidModels } from '@zerospin/core/models/assertValidModels';
import type { IAggregateSessionReplayRequirements } from '@zerospin/core/sessionExecution/requirements';
import type { ISubmissionRequest } from '@zerospin/core/submission/types';
import { coreAbbreviations } from '@zerospin/core/utils/coreAbbreviations';
import { encodeRpcOutcome } from '@zerospin/core/utils/encodeRpcOutcome';
import { zerospinDevtoolsStore } from '@zerospin/devtools/zerospinDevtoolsStore';
import { makeZerospinError, type IAnyError } from '@zerospin/error';
import { makeIdFromAbbreviation } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import { applicationLayer as getApplicationLayer } from './browserSession/applicationLayer.ts';
import { captureLocalAggregateInputs } from './browserSession/decodeSessionInputs.ts';
import { encodeSeedResources } from './browserSession/encodeSeedResources.ts';
import type { IStandaloneSessionInitialization } from './browserSession/types.ts';
import { makeSessionLifecycle } from './makeSessionLifecycle.ts';
import { openAggregateSessionReplica } from './sessionReplica/openAggregateSessionReplica.ts';
import type { ISessionRuntimeServices } from './sessionRuntime.ts';
import { makeStandaloneAggregateConnection } from './StandaloneNode/makeStandaloneAggregateConnection.ts';
import {
  encodeStandaloneClaims,
  standalonePath,
  standaloneStorageKey,
} from './StandaloneNode/standaloneIdentity.ts';
const STANDALONE_SYSTEM_NAME = 'standalone';

export type IStandaloneAggregateSessionInputs<
  D extends IAggregateSessionDefinition,
  L extends Layer.Layer<never, IAnyError, never> = Layer.Layer<never>,
  P extends string = string,
> = {
  sharedWorkerUrl: string;
  discardUnrestorable?: boolean;
  layer?: L;
} & ([
  Exclude<
    IAggregateSessionReplayRequirements<NoInfer<D>>,
    ISessionRuntimeServices
  >,
] extends [never]
  ? unknown
  : {
      layer: Layer.Layer<
        Exclude<
          IAggregateSessionReplayRequirements<NoInfer<D>>,
          ISessionRuntimeServices
        >,
        IAnyError,
        never
      >;
    }) &
  IStandaloneSessionInitialization<D['identity'], D['models'], P>;

/** Construct a cold persistent local aggregate without backend transport. */
export function makeStandaloneAggregateSession<
  const D extends IAggregateSessionDefinition,
  L extends Layer.Layer<never, IAnyError, never> = Layer.Layer<never>,
  const P extends string = string,
>(
  props: {
    definition: IStandaloneAggregateSessionDefinition<D>;
  } & IStandaloneAggregateSessionInputs<D, L, P>,
): IAggregateSession<D, ISessionRuntimeServices | Layer.Success<L>> & {
  readonly systemName: D['systemName'];
  readonly claimsSchema: D['claimsSchema'];
  initialize(): Promise<void>;
  dispose(): Promise<void>;
  reset(): Promise<void>;
} {
  const {
    definition,
    layer: suppliedLayer,
    sharedWorkerUrl,
    discardUnrestorable = false,
    backupPath,
    ...inputs
  } = props;
  if (
    definition.systemName !== STANDALONE_SYSTEM_NAME ||
    !Schema.is(Schema.NonEmptyString)(sharedWorkerUrl)
  ) {
    throw makeZerospinError('standalone-shared-worker-required');
  }
  assertValidModels({
    models: definition.models,
    serviceModels: definition.serviceModels,
    context: 'makeStandaloneAggregateSession',
  });
  const layer = getApplicationLayer(suppliedLayer);
  const boundInitialization = captureLocalAggregateInputs(definition, inputs);
  const pattern = RoutePattern.parse(
    Schema.decodeUnknownSync(Schema.instanceOf(RoutePattern))(backupPath)
      .source,
  );
  let activeConnection:
    | ReturnType<typeof makeStandaloneAggregateConnection>
    | undefined;
  let lifecycle: ReturnType<typeof makeSessionLifecycle<unknown, never>>;
  const session = makeAggregateSession<D, unknown>({
    sessionDefinition: definition,
    onTerminalFailure: () => lifecycle.retire(),
    execution: {
      runSync: program => lifecycle.runSync(program),
      runPromise: (program, options) => lifecycle.runPromise(program, options),
    },
  });
  let started = false;
  let resetting: Promise<void> | undefined;
  let epoch = 0;
  lifecycle = makeSessionLifecycle<unknown, never>({
    layer,
    reportFailure: session.reportFailure,
    store: session.store,
    infrastructure: Layer.empty,
    telemetryCollector: session.store.getState().telemetryCollector,
    onDispose: () => {
      if (session.sessionId !== null) {
        zerospinDevtoolsStore
          .getState()
          .removeAggregateSession(session.sessionId);
      }
      session.release();
    },
  });
  const start = (reset: boolean) =>
    lifecycle.initialize(({ execution, signal }) =>
      Effect.gen(function* () {
        const { claims, encoded } = encodeStandaloneClaims(
          definition,
          boundInitialization.claims,
        );
        const path = standalonePath(pattern, claims);
        const key = yield* Effect.promise(() =>
          standaloneStorageKey(definition, path),
        );
        const seeds = yield* encodeSeedResources({
          sessionDefinition: definition,
          resources: boundInitialization.resources,
          invalidModelCode: 'standalone-resource-model-invalid',
        });
        const resources = seeds.map(({ resource }) =>
          mapValues(resource, value =>
            value instanceof Date ? value.toISOString() : value,
          ),
        );
        const attachment = {
          sessionName: definition.sessionName,
          pattern: pattern.source,
          path,
          claims: encoded,
          resources,
          ...(reset ? { reset: true } : {}),
          discardUnrestorable: Schema.decodeUnknownSync(Schema.Boolean)(
            discardUnrestorable,
          ),
        };
        const sessionId = yield* makeIdFromAbbreviation({
          abbreviation: coreAbbreviations.session,
        });
        const connection = makeStandaloneAggregateConnection({
          sessionId,
          key,
          attachment,
          signal,
          sharedWorkerUrl,
          onControls: controls => {
            if (signal.aborted) return;
            zerospinDevtoolsStore.getState().addAggregateSession({
              sessionId,
              session,
              getPushPaused: () =>
                execution.runPromise(
                  controls.getPushPaused.pipe(encodeRpcOutcome),
                ),
              setPushPaused: input =>
                execution.runPromise(
                  controls.setPushPaused(input).pipe(encodeRpcOutcome),
                ),
              pushNow: () =>
                execution.runPromise(controls.pushNow.pipe(encodeRpcOutcome)),
            });
          },
          onProtocolFailure: error => {
            if (!signal.aborted) {
              session.reportFailure({ origin: 'session', error });
            }
          },
        });
        activeConnection = connection;
        const replica = yield* openAggregateSessionReplica({
          standalone: true,
          session,
          sessionId,
          execution,
          connection,
          boundClaims: claims,
          signal,
          reportFailure: session.reportFailure,
        });
        yield* connection.start(replica);
      }),
    );
  const initialize = () => {
    const state = session.store.getState();
    if (state.status === 'failed') return Promise.reject(state.failure);
    if (resetting !== undefined) {
      throw makeZerospinError('session-already-mounted');
    }
    const result = start(false);
    started = true;
    return result;
  };
  const reset = (): Promise<void> => {
    const state = session.store.getState();
    if (state.status === 'failed') return Promise.reject(state.failure);
    if (resetting !== undefined) return resetting;
    if (!started) {
      return Promise.reject(
        makeZerospinError('standalone-initialization-required'),
      );
    }
    const current = ++epoch;
    resetting = (async () => {
      await lifecycle.dispose();
      if (current !== epoch) {
        throw makeZerospinError('session-initialization-canceled');
      }
      await start(true);
    })().finally(() => {
      resetting = undefined;
    });
    return resetting;
  };
  return Object.assign(session, {
    readSubmissions(request: ISubmissionRequest) {
      if (!activeConnection) throw makeZerospinError('node-tab-detached');
      return activeConnection.readSubmissions(request);
    },
    claimsSchema: definition.claimsSchema,
    systemName: definition.systemName,
    initialize,
    reset,
    dispose: () => {
      epoch += 1;
      return lifecycle.dispose();
    },
  });
}
