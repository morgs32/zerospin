import { makeSessionLifecycle } from '@zerospin/browser/makeSessionLifecycle';
import type { IAggregateNodeSnapshot } from '@zerospin/core/AggregateNode/AggregateNode';
import type { AggregateNodeCommandCoverageSchema } from '@zerospin/core/AggregateNode/AggregateNodeCommandSchema';
import type { IAggregateNodeCommand } from '@zerospin/core/AggregateNode/types';
import { decodeRetainedAggregateSessionCommand } from '@zerospin/core/aggregateSession/decodeRetainedAggregateSessionCommand';
import { installAggregateNodeView } from '@zerospin/core/aggregateSession/installAggregateNodeView';
import { makeAggregateSession } from '@zerospin/core/aggregateSession/make/makeAggregateSession';
import { makeInitializedAggregateSession } from '@zerospin/core/aggregateSession/makeInitializedAggregateSession';
import { stageAggregateSessionCommand } from '@zerospin/core/aggregateSession/stageCommand/stageAggregateSessionCommand';
import type {
  IAnyAggregateSessionDefinition,
  IStandaloneAggregateSessionDefinition,
} from '@zerospin/core/aggregateSession/types';
import { assertValidModels } from '@zerospin/core/models/assertValidModels';
import type { IEncodedResourceShape } from '@zerospin/core/models/types';
import { drainStandaloneCommands } from '@zerospin/core/StandaloneNode/drainStandaloneCommands';
import type {
  ISubmission,
  ISubmissionRequest,
} from '@zerospin/core/submission/types';
import {
  makeZerospinError,
  mapParseError,
  type PublicFailureSchema,
} from '@zerospin/error';
import type { IInferDecodedRow } from '@zerospin/shapes';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import { openNativeStandaloneNodeOwner } from './openNativeStandaloneNodeOwner.ts';
import { openPersistentAggregateReplica } from './openPersistentAggregateReplica.ts';

const configurationSchema = Schema.Struct({
  aggregateId: Schema.NonEmptyString,
  identity: Schema.Record(Schema.String, Schema.Unknown),
});

type IResolution = NonNullable<
  (typeof AggregateNodeCommandCoverageSchema.Type)['resolution']
>;
type ISnapshot = Readonly<{
  resources: Readonly<Record<string, readonly IEncodedResourceShape[]>>;
  observedAtMs: number;
}>;
type IResult =
  | Readonly<{ _tag: 'Success'; resolution: IResolution }>
  | Readonly<{
      _tag: 'Failure';
      failure: typeof PublicFailureSchema.Type;
      resolution: IResolution | null;
    }>;
type INativeStandaloneSession = Readonly<{
  snapshot(): Promise<ISnapshot>;
  readSubmissions(request: ISubmissionRequest): Promise<readonly ISubmission[]>;
  submit(
    commandName: string,
    payload: unknown,
  ): Promise<{
    result: IResult;
    snapshot: ISnapshot;
  }>;
  dispose(): Promise<void>;
}>;

/** Settle the persistent staging journal before publishing only committed model rows. */
export async function makeNativeStandaloneSession<
  const D extends IAnyAggregateSessionDefinition,
>(props: {
  sessionDefinition: IStandaloneAggregateSessionDefinition<D>;
  configuration: {
    aggregateId: string;
    identity: IInferDecodedRow<NoInfer<D['identity']>>;
  };
  signal?: AbortSignal;
}): Promise<INativeStandaloneSession> {
  const { signal: hostSignal } = props;
  // The Native bridge submits commands by name after the caller's model graph is checked.
  const sessionDefinition: IAnyAggregateSessionDefinition =
    props.sessionDefinition;
  if (sessionDefinition.systemName !== 'standalone') {
    throw makeZerospinError('native-session-identity-mismatch');
  }
  assertValidModels({
    models: sessionDefinition.models,
    serviceModels: sessionDefinition.serviceModels,
    context: 'makeNativeStandaloneSession',
  });
  const { aggregateId, identity } = Schema.decodeUnknownEffect(
    configurationSchema,
  )(props.configuration, { onExcessProperty: 'error' }).pipe(
    mapParseError({
      code: 'session-identity-binding-invalid',
      prefix: 'Invalid standalone configuration',
    }),
    Effect.runSync,
  );
  let runtime: ReturnType<typeof makeSessionLifecycle<unknown, never>>;
  const session = makeAggregateSession({
    sessionDefinition,
    onTerminalFailure: () => runtime.retire(),
    execution: {
      runSync: program => runtime.runSync(program),
      runPromise: (program, options) => runtime.runPromise(program, options),
    },
  });
  runtime = makeSessionLifecycle<unknown, never>({
    layer: undefined,
    infrastructure: Layer.empty,
    reportFailure: session.reportFailure,
    store: session.store,
    telemetryCollector: session.store.getState().telemetryCollector,
    onDispose: () => session.release(),
  });
  let serial: Promise<unknown> = Promise.resolve();
  let disposal: Promise<void> | undefined;
  const enqueue = <A>(work: () => Promise<A>): Promise<A> => {
    if (disposal !== undefined) {
      return Promise.reject(makeZerospinError('native-session-disposed'));
    }
    const next = serial.then(work);
    serial = next.catch(() => undefined);
    return next;
  };
  const dispose = () => {
    if (disposal !== undefined) return disposal;
    hostSignal?.removeEventListener('abort', abort);
    disposal = serial.then(() => runtime.dispose());
    return disposal;
  };
  const abort = () => {
    void dispose().catch(() => undefined);
  };
  hostSignal?.addEventListener('abort', abort, { once: true });
  if (hostSignal?.aborted) abort();

  let controls: Omit<INativeStandaloneSession, 'dispose'> | undefined;
  try {
    if (disposal !== undefined) {
      throw makeZerospinError('native-session-disposed');
    }
    await runtime.initialize(({ execution, signal }) =>
      Effect.gen(function* () {
        const owner = yield* openNativeStandaloneNodeOwner({
          sessionDefinition,
          aggregateId,
          identity,
        });
        const { node, nodeId, definition, claims } = owner;
        const replica = yield* openPersistentAggregateReplica({
          sessionDefinition,
          claims: definition.identity.claims,
          owner,
          signal,
        });

        /*
         * Bring the Native replica to an authoritative local snapshot before returning to Swift.
         * 1. Redeliver retained submissions without staging them again.
         * 2. Execute the local queue and require a final for each submission.
         * 3. Install the exact snapshot that the caller will present.
         */
        const settlePending = Effect.fn('nativeStandalone.settlePending')(
          function* () {
            // 1 — A lost reply can leave an already retained original in this list.
            const pending: IAggregateNodeCommand[] = [];
            for (const row of replica.readPending()) {
              const command = yield* decodeRetainedAggregateSessionCommand(
                row,
                {
                  definition: sessionDefinition,
                  identity: definition.identity,
                  sessionId: replica.sessionId,
                },
              );
              yield* Effect.promise(() => node.accept(command, nodeId));
              pending.push(command);
            }

            // 2 — Capture committed rows only. A prediction cannot settle submit().
            yield* drainStandaloneCommands({
              node,
              expectedNodeId: nodeId,
            });
            const captured = yield* Effect.promise(() =>
              node.snapshot({
                pendingCommands: pending,
              }),
            );
            if (
              captured.commandCoverage.some(
                coverage => coverage.resolution === null,
              )
            ) {
              return yield* makeZerospinError('node-command-final-missing');
            }

            // 3 — Consume coverage in the persistent replica before returning to the host.
            const installed = yield* installAggregateNodeView({
              standalone: true,
              db: replica.db,
              definition: sessionDefinition,
              sessionId: replica.sessionId,
              delivery: { ...captured, _tag: 'Snapshot', generation: 0 },
            });
            return { captured, installed };
          },
        );
        const initial = yield* settlePending();
        const initialized = yield* makeInitializedAggregateSession({
          sessionDefinition,
          db: replica.db,
          admitted: {
            sessionId: replica.sessionId,
            aggregateId,
            actorName: sessionDefinition.actorName,
            actorVersion: sessionDefinition.actorVersion,
            claims,
          },
        });
        session.store.setState({
          status: 'ready',
          initialized,
          aggregateIndex: initial.installed.aggregateIndex,
          dispositionChainHash: initial.installed.dispositionChainHash,
          pushIndex: initial.captured.pushIndex,
        });

        const present = (captured: IAggregateNodeSnapshot) =>
          Effect.map(Clock.currentTimeMillis, observedAtMs => ({
            resources: mapValues(sessionDefinition.models, (_model, name) =>
              captured.resources.filter(row => row.modelName === name),
            ),
            observedAtMs,
          }));
        const snapshot = () =>
          execution.runPromise(
            Effect.gen(function* () {
              const { captured } = yield* settlePending();
              return yield* present(captured);
            }),
          );
        controls = {
          readSubmissions: page =>
            enqueue(() =>
              node.readSubmissions({ expectedNodeId: nodeId, claims, page }),
            ),
          snapshot: () => enqueue(snapshot),
          submit: (commandName, payload) =>
            enqueue(async () => {
              if (replica.readPending().length > 0) await snapshot();
              const staged = stageAggregateSessionCommand({
                session,
                contractName: commandName,
                payload: Schema.decodeUnknownSync(
                  Schema.Record(Schema.String, Schema.Unknown),
                )(payload),
              });
              if (staged._tag === 'Failure') {
                return {
                  result: {
                    _tag: 'Failure',
                    failure: staged.failure.toJson(),
                    resolution: null,
                  },
                  snapshot: await snapshot(),
                };
              }
              return execution.runPromise(
                Effect.gen(function* () {
                  const { captured } = yield* settlePending();
                  const resolution = captured.commandCoverage.find(
                    coverage =>
                      coverage.sessionId === staged.success.sessionId &&
                      coverage.sessionIndex === staged.success.sessionIndex,
                  )?.resolution;
                  if (resolution == null) {
                    return yield* makeZerospinError(
                      'node-command-final-missing',
                    );
                  }
                  return {
                    result:
                      resolution.failure === null
                        ? { _tag: 'Success', resolution }
                        : {
                            _tag: 'Failure',
                            failure: resolution.failure,
                            resolution,
                          },
                    snapshot: yield* present(captured),
                  };
                }),
              );
            }),
        };
      }),
    );
    if (controls === undefined || disposal !== undefined) {
      throw makeZerospinError('native-session-disposed');
    }
    return { ...controls, dispose };
  } catch (failure) {
    await dispose().catch(() => undefined);
    throw failure;
  }
}
