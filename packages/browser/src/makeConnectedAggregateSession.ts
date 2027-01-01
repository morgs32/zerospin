import { makeAggregateSession } from '@zerospin/core/aggregateSession/make/makeAggregateSession';
import { makeAggregateSessionSpec } from '@zerospin/core/aggregateSession/make/makeAggregateSessionSpec';
import type {
  IAggregateSession,
  IAggregateSessionDefinition,
  ISessionId,
} from '@zerospin/core/aggregateSession/types';
import { assertAggregateSessionClaims } from '@zerospin/core/identity/sameSessionIdentity';
import { PublishableKey } from '@zerospin/core/services/PublishableKey';
import { ZerospinApiUrl } from '@zerospin/core/services/ZerospinApiUrl';
import type { IAggregateSessionReplayRequirements } from '@zerospin/core/sessionExecution/requirements';
import type { ISubmissionRequest } from '@zerospin/core/submission/types';
import { coreAbbreviations } from '@zerospin/core/utils/coreAbbreviations';
import { encodeRpcOutcome } from '@zerospin/core/utils/encodeRpcOutcome';
import { zerospinDevtoolsStore } from '@zerospin/devtools/zerospinDevtoolsStore';
import { makeZerospinError, type IAnyError } from '@zerospin/error';
import { readSpanTraceContext, TelemetryBatchSchema } from '@zerospin/logger';
import { makeIdFromAbbreviation } from '@zerospin/shapes';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Layer from 'effect/Layer';
import * as Redacted from 'effect/Redacted';
import * as Schema from 'effect/Schema';

import { makeConnectedAggregateConnection } from './AggregateNode/makeConnectedAggregateConnection.ts';
import { applicationLayer as getApplicationLayer } from './browserSession/applicationLayer.ts';
import type { IBrowserSessionInitializeOptions } from './browserSession/types.ts';
import {
  readConnectedUser,
  subscribeConnectedUser,
  type IConnectedUserBinding,
} from './connectedUser.ts';
import { makeSessionLifecycle } from './makeSessionLifecycle.ts';
import { openAggregateSessionReplica } from './sessionReplica/openAggregateSessionReplica.ts';
import type { ISessionRuntimeServices } from './sessionRuntime.ts';

export type IConnectedAggregateSessionInputs<
  D extends IAggregateSessionDefinition,
  L extends Layer.Layer<never, IAnyError, never>,
> = {
  sharedWorkerUrl: string;
  connectedUser: IConnectedUserBinding;
  layer: L &
    Layer.Layer<
      | PublishableKey
      | ZerospinApiUrl
      | Exclude<
          IAggregateSessionReplayRequirements<NoInfer<D>>,
          ISessionRuntimeServices
        >,
      IAnyError,
      never
    >;
  aggregateId: string;
  diagnostics?: boolean;
};

/** Construct a cold connected aggregate; the pure declaration stays separate from host wiring. */
export function makeConnectedAggregateSession<
  const D extends IAggregateSessionDefinition,
  L extends Layer.Layer<never, IAnyError, never>,
>(
  props: { definition: D } & IConnectedAggregateSessionInputs<D, L>,
): IAggregateSession<D, ISessionRuntimeServices | Layer.Success<L>> & {
  readonly systemName: D['systemName'];
  readonly claimsSchema: D['claimsSchema'];
  initialize(options?: IBrowserSessionInitializeOptions): Promise<void>;
  getLocalStorageWriter(): <T>(write: () => Promise<T>) => Promise<T>;
  dispose(): Promise<void>;
} {
  const {
    definition,
    layer: suppliedLayer,
    sharedWorkerUrl,
    connectedUser,
    aggregateId: requestedAggregateId,
    diagnostics = false,
  } = props;
  const aggregateId = Schema.decodeUnknownSync(Schema.String)(
    requestedAggregateId,
  );
  const { claimsSchema, systemName } = definition;
  if (
    suppliedLayer === undefined ||
    !Schema.is(Schema.NonEmptyString)(sharedWorkerUrl)
  ) {
    throw new Error(
      'Connected aggregate sessions require a layer and a SharedWorker URL',
    );
  }
  const layer = getApplicationLayer(suppliedLayer);
  let lifecycle: ReturnType<typeof makeSessionLifecycle<unknown, never>>;
  const coreSession = makeAggregateSession<D, unknown>({
    sessionDefinition: definition,
    onTerminalFailure: () => lifecycle.retire(),
    execution: {
      runSync: program => lifecycle.runSync(program),
      runPromise: (program, options) => lifecycle.runPromise(program, options),
    },
  });
  lifecycle = makeSessionLifecycle({
    layer,
    reportFailure: coreSession.reportFailure,
    store: coreSession.store,
    telemetryCollector: coreSession.store.getState().telemetryCollector,
    infrastructure: Layer.empty,
    onDispose: () => coreSession.release(),
  });
  let activeConnection:
    | ReturnType<typeof makeConnectedAggregateConnection>
    | undefined;
  let unsubscribe: (() => void) | undefined;
  let authenticatedClaims: Readonly<Record<string, unknown>> | undefined;
  let registeredSessionId: ISessionId | null = null;
  const initialize = (
    options?: IBrowserSessionInitializeOptions,
  ): Promise<void> => {
    unsubscribe ??= subscribeConnectedUser(() => {
      void readConnectedUser()
        .then(async selection => {
          if (selection.revision > connectedUser.revision) await dispose();
        })
        .catch(error =>
          coreSession.reportFailure({ origin: 'session', error }),
        );
    });
    return lifecycle.initialize(({ execution, signal }) =>
      Effect.gen(function* () {
        const sessionId = yield* makeIdFromAbbreviation({
          abbreviation: coreAbbreviations.session,
        });
        if (registeredSessionId !== null) {
          zerospinDevtoolsStore
            .getState()
            .removeAggregateSession(registeredSessionId);
        }
        registeredSessionId = sessionId;
        zerospinDevtoolsStore
          .getState()
          .addAggregateSession({ sessionId, session: coreSession });
        const startedAt = performance.now();
        const startup = Effect.gen(function* () {
          if (diagnostics) {
            yield* Effect.logInfo('Session startup').pipe(
              Effect.annotateLogs({
                phase: 'session.initialize',
                outcome: 'started',
              }),
            );
          }
          const span = diagnostics ? yield* Effect.currentSpan : null;
          const apiUrl = yield* ZerospinApiUrl;
          const publishableKey = Redacted.value(yield* PublishableKey);
          const startupDiagnostics: Parameters<
            typeof makeConnectedAggregateConnection
          >[0]['diagnostics'] =
            !diagnostics || span === null
              ? undefined
              : {
                  startupId: sessionId,
                  traceContext: readSpanTraceContext(span),
                  recordPhase: (phase, durationMs, outcome, errorCode) => {
                    try {
                      execution.runSync(
                        Effect.logInfo('Session startup phase').pipe(
                          Effect.annotateLogs({
                            startupId: sessionId,
                            phase,
                            durationMs,
                            outcome,
                            errorCode,
                          }),
                          Effect.withParentSpan(span),
                        ),
                      );
                    } catch {
                      // Diagnostics cannot change startup or survive its closed execution lifetime.
                    }
                  },
                  onTelemetry: incoming => {
                    try {
                      const batch =
                        Schema.decodeUnknownSync(TelemetryBatchSchema)(
                          incoming,
                        );
                      coreSession.store
                        .getState()
                        .telemetryCollector.merge(batch);
                      for (const log of batch.logs) {
                        console[log.level](log.message, log.payload);
                      }
                      for (const completed of batch.spans) {
                        console.info('SharedWorker startup span', completed);
                      }
                    } catch {
                      // Malformed or undeliverable diagnostics never fail the session.
                    }
                  },
                };
          const connection = makeConnectedAggregateConnection({
            sessionId,
            signal,
            aggregateId,
            userId: connectedUser.userId,
            revision: connectedUser.revision,
            offline: connectedUser.getCredentials === undefined,
            // Disposal still needs this user-bound callback after session execution aborts.
            getAdmission: () =>
              Effect.runPromise(
                Effect.suspend(
                  () =>
                    connectedUser.getCredentials?.() ??
                    Effect.fail(
                      makeZerospinError('node-credentials-unavailable'),
                    ),
                ).pipe(
                  Effect.map(credentials => ({ aggregateId, credentials })),
                  encodeRpcOutcome,
                ),
              ),
            sharedWorkerUrl,
            boundClaims: authenticatedClaims,
            retryConnection: options?.retryConnection,
            onProtocolFailure: error => {
              if (!signal.aborted) {
                coreSession.reportFailure({ origin: 'session', error });
              }
            },
            diagnostics: startupDiagnostics,
            request: {
              apiUrl,
              publishableKey,
              systemName,
              aggregateName: definition.aggregateName,
              aggregateVersion: definition.aggregateVersion,
              sessionName: definition.sessionName,
              lock: makeAggregateSessionSpec(definition).aggregateSessionLock,
            },
          });
          activeConnection = connection;
          const replica = yield* openAggregateSessionReplica({
            session: coreSession,
            sessionId,
            execution,
            reportFailure: coreSession.reportFailure,
            signal,
            boundClaims: authenticatedClaims,
            onAuthenticatedClaims: claims => {
              if (claims.aggregateId !== aggregateId) {
                throw makeZerospinError('session-aggregate-selection-mismatch');
              }
              assertAggregateSessionClaims(authenticatedClaims, claims);
              authenticatedClaims ??= structuredClone(claims);
            },
            connection,
            diagnostics: startupDiagnostics,
          });
          yield* connection.start(replica);
          if (signal.aborted) return;
          zerospinDevtoolsStore.getState().addAggregateSession({
            sessionId,
            session: coreSession,
            getPushPaused: () =>
              execution.runPromise(
                connection.getPushPaused.pipe(encodeRpcOutcome),
              ),
            setPushPaused: (pushPausedProps: { pushPaused: boolean }) =>
              execution.runPromise(
                connection
                  .setPushPaused(pushPausedProps)
                  .pipe(encodeRpcOutcome),
              ),
            pushNow: () =>
              execution.runPromise(connection.pushNow.pipe(encodeRpcOutcome)),
          });
        });
        yield* diagnostics
          ? startup.pipe(
              Effect.onExit(exit => {
                const error = Exit.isFailure(exit)
                  ? Cause.squash(exit.cause)
                  : null;
                return Effect.logInfo('Session startup complete').pipe(
                  Effect.annotateLogs({
                    phase: 'session.initialize',
                    durationMs: performance.now() - startedAt,
                    outcome:
                      Exit.isFailure(exit) &&
                      !Cause.hasInterruptsOnly(exit.cause)
                        ? 'failed'
                        : signal.aborted || Exit.isFailure(exit)
                          ? 'cancelled'
                          : 'ready',
                    errorCode:
                      error !== null &&
                      typeof error === 'object' &&
                      'code' in error
                        ? String(error.code)
                        : null,
                  }),
                );
              }),
              Effect.withSpan('session.initialize'),
              Effect.annotateLogs({ startupId: sessionId }),
            )
          : startup;
      }),
    );
  };
  const dispose = (): Promise<void> => {
    unsubscribe?.();
    unsubscribe = undefined;
    if (registeredSessionId !== null) {
      zerospinDevtoolsStore
        .getState()
        .removeAggregateSession(registeredSessionId);
      registeredSessionId = null;
    }
    return lifecycle.dispose();
  };
  return Object.assign(coreSession, {
    readSubmissions(request: ISubmissionRequest) {
      if (!activeConnection) throw makeZerospinError('node-tab-detached');
      return activeConnection.readSubmissions(request);
    },
    systemName,
    claimsSchema,
    initialize,
    getLocalStorageWriter() {
      if (!activeConnection || !coreSession.store.getState().initialized) {
        throw makeZerospinError('node-tab-detached');
      }
      return activeConnection.getLocalStorageWriter();
    },
    dispose,
  });
}
