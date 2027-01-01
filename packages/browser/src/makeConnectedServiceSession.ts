import type { ISessionId } from '@zerospin/core/aggregateSession/types';
import { assertSessionClaims } from '@zerospin/core/identity/assertSessionClaims';
import { PublishableKey } from '@zerospin/core/services/PublishableKey';
import { ZerospinApiUrl } from '@zerospin/core/services/ZerospinApiUrl';
import { makeServiceSession as makeCoreServiceSession } from '@zerospin/core/serviceSession/make/makeServiceSession';
import { makeServiceSessionSpec } from '@zerospin/core/serviceSession/make/makeServiceSessionSpec';
import type {
  IServiceSession,
  IServiceSessionDefinition,
} from '@zerospin/core/serviceSession/types';
import type { IServiceSessionReplayRequirements } from '@zerospin/core/sessionExecution/requirements';
import type { ISubmissionRequest } from '@zerospin/core/submission/types';
import { coreAbbreviations } from '@zerospin/core/utils/coreAbbreviations';
import { encodeRpcOutcome } from '@zerospin/core/utils/encodeRpcOutcome';
import { zerospinDevtoolsStore } from '@zerospin/devtools/zerospinDevtoolsStore';
import { makeZerospinError, type IAnyError } from '@zerospin/error';
import { makeIdFromAbbreviation } from '@zerospin/shapes';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Layer from 'effect/Layer';
import * as Redacted from 'effect/Redacted';
import * as Schema from 'effect/Schema';

import { applicationLayer as getApplicationLayer } from './browserSession/applicationLayer.ts';
import type { IBrowserSessionInitializeOptions } from './browserSession/types.ts';
import {
  readConnectedUser,
  subscribeConnectedUser,
  type IConnectedUserBinding,
} from './connectedUser.ts';
import { makeSessionLifecycle } from './makeSessionLifecycle.ts';
import { makeConnectedServiceConnection } from './ServiceNode/makeConnectedServiceConnection.ts';
import { openServiceSessionReplica } from './sessionReplica/openServiceSessionReplica.ts';
import type { ISessionRuntimeServices } from './sessionRuntime.ts';

export type IConnectedServiceSessionInputs<
  D extends IServiceSessionDefinition,
  L extends Layer.Layer<never, IAnyError, never>,
> = {
  sharedWorkerUrl: string;
  connectedUser: IConnectedUserBinding;
  diagnostics?: boolean;
  layer: L &
    Layer.Layer<
      | PublishableKey
      | ZerospinApiUrl
      | Exclude<
          IServiceSessionReplayRequirements<NoInfer<D>>,
          ISessionRuntimeServices
        >,
      IAnyError,
      never
    >;
};

/** Construct a cold connected service; the pure declaration stays separate from host wiring. */
export function makeConnectedServiceSession<
  const D extends IServiceSessionDefinition,
  L extends Layer.Layer<never, IAnyError, never>,
>(
  props: { definition: D } & IConnectedServiceSessionInputs<D, L>,
): IServiceSession<
  D,
  D['models'],
  ISessionRuntimeServices | Layer.Success<L>
> & {
  readonly systemName: D['systemName'];
  readonly claimsSchema: D['claimsSchema'];
  initialize(options?: IBrowserSessionInitializeOptions): Promise<void>;
  dispose(): Promise<void>;
} {
  const {
    definition,
    layer: suppliedLayer,
    sharedWorkerUrl,
    connectedUser,
    diagnostics = false,
  } = props;
  const { claimsSchema, systemName } = definition;
  if (
    suppliedLayer === undefined ||
    !Schema.is(Schema.NonEmptyString)(sharedWorkerUrl)
  ) {
    throw new Error(
      'Connected service sessions require a layer and a SharedWorker URL',
    );
  }
  const layer = getApplicationLayer(suppliedLayer);
  let activeConnection:
    | ReturnType<typeof makeConnectedServiceConnection>
    | undefined;
  let lifecycle: ReturnType<typeof makeSessionLifecycle<unknown, never>>;
  const coreSession = makeCoreServiceSession<D, D['models'], unknown>({
    sessionDefinition: definition,
    onTerminalFailure: () => lifecycle.retire(),
    execution: {
      runSync: program => lifecycle.runSync(program),
      runPromise: (program, options) => lifecycle.runPromise(program, options),
    },
    models: definition.models,
  });
  lifecycle = makeSessionLifecycle({
    layer,
    reportFailure: coreSession.reportFailure,
    store: coreSession.store,
    telemetryCollector: coreSession.store.getState().telemetryCollector,
    infrastructure: Layer.empty,
    onDispose: () => coreSession.release(),
  });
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
            .removeServiceSession(registeredSessionId);
        }
        registeredSessionId = sessionId;
        zerospinDevtoolsStore
          .getState()
          .addServiceSession({ sessionId, session: coreSession });
        let startedAt = 0;
        if (diagnostics) {
          try {
            startedAt = performance.now();
          } catch {
            // Timing is optional diagnostic context.
          }
        }
        const startup = Effect.gen(function* () {
          const span = diagnostics ? yield* Effect.currentSpan : null;
          const apiUrl = yield* ZerospinApiUrl;
          const publishableKey = Redacted.value(yield* PublishableKey);
          const connection = makeConnectedServiceConnection({
            sessionId,
            signal,
            diagnostics:
              span === null
                ? undefined
                : {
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
                        // Diagnostics cannot change startup or outlive the execution runtime.
                      }
                    },
                  },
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
                  Effect.map(credentials => ({ credentials })),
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
            request: {
              apiUrl,
              publishableKey,
              systemName,
              serviceName: definition.serviceName,
              serviceVersion: definition.serviceVersion,
              sessionName: definition.sessionName,
              lock: makeServiceSessionSpec(definition).serviceSessionLock,
            },
          });
          activeConnection = connection;
          const replica = yield* openServiceSessionReplica({
            session: coreSession,
            sessionId,
            execution,
            reportFailure: coreSession.reportFailure,
            signal,
            boundClaims: authenticatedClaims,
            onAuthenticatedClaims: claims => {
              assertSessionClaims(authenticatedClaims, claims);
              authenticatedClaims ??= structuredClone(claims);
            },
            connection,
          });
          yield* connection.start(replica);
          if (signal.aborted) return;
        });
        yield* diagnostics
          ? startup.pipe(
              Effect.onExit(exit => {
                const error = Exit.isFailure(exit)
                  ? Cause.squash(exit.cause)
                  : null;
                return Effect.suspend(() =>
                  Effect.logInfo('Session startup complete').pipe(
                    Effect.annotateLogs({
                      startupId: sessionId,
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
                  ),
                ).pipe(Effect.catchCause(() => Effect.void));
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
        .removeServiceSession(registeredSessionId);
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
    dispose,
  });
}
