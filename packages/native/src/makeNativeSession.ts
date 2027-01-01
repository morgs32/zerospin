import { receiveCommandRows } from '@zerospin/browser/AggregateNode/receiveCommandRows';
import { makeSessionLifecycle } from '@zerospin/browser/makeSessionLifecycle';
import { isRenewalUnavailable } from '@zerospin/browser/Node/isRenewalUnavailable';
import { makeSessionFailureObserver } from '@zerospin/browser/Node/makeSessionFailureObserver';
import { makeOutboxSubscriber } from '@zerospin/browser/outbox/makeOutboxSubscriber';
import { makeSessionCommandHandoff } from '@zerospin/browser/outbox/makeSessionCommandHandoff';
import { makeAggregateReplicaReceiver } from '@zerospin/browser/sessionReplica/makeAggregateReplicaReceiver';
import { AggregateNodeCommandSchema } from '@zerospin/core/AggregateNode/AggregateNodeCommandSchema';
import type { IAggregateNodeCommand } from '@zerospin/core/AggregateNode/types';
import { decodeRetainedAggregateSessionCommand } from '@zerospin/core/aggregateSession/decodeRetainedAggregateSessionCommand';
import { makeAggregateSession } from '@zerospin/core/aggregateSession/make/makeAggregateSession';
import { stageAggregateSessionCommand } from '@zerospin/core/aggregateSession/stageCommand/stageAggregateSessionCommand';
import type { IAnyAggregateSessionDefinition } from '@zerospin/core/aggregateSession/types';
import { resolveSessionFailure } from '@zerospin/core/contracts/failureCodec';
import { makeResourceFromEncodedRow } from '@zerospin/core/Node/resourceEnvelope';
import { sessionSubmissionKey } from '@zerospin/core/Node/sessionSubmissionKey';
import type {
  ISubmission,
  ISubmissionRequest,
} from '@zerospin/core/submission/types';
import {
  isZerospinError,
  makeZerospinError,
  prettyUnknownFailure,
} from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import {
  decodeAggregateNativeSessionInputs,
  type IAggregateNativeConfiguration,
} from './decodeAggregateNativeSessionInputs.ts';
import { openAggregateNativeNodeOwner } from './openAggregateNativeNodeOwner.ts';
import { openPersistentAggregateReplica } from './openPersistentAggregateReplica.ts';

/*
 * Run a connected Aggregate session under Swift's directory lease.
 * 1. Bind the configuration and cancellation lifetime.
 * 2. Acquire Node and replica files for one identity.
 * 3. Restore handoff and request coverage for retained submissions.
 * 4. Subscribe and install the first view before exposing controls.
 * 5. Start synchronization or unwind a failed initialization.
 */
export async function makeNativeSession(props: {
  sessionDefinition: IAnyAggregateSessionDefinition;
  configuration: IAggregateNativeConfiguration;
  changed(): void;
  getCredentials?(): Promise<Readonly<Record<string, unknown>>>;
  signal?: AbortSignal;
}) {
  // 1 — Invalid configuration must fail before opening either file.
  const { configuration, claims, request } =
    decodeAggregateNativeSessionInputs(props);
  const changed = props.changed.bind(props);
  const {
    sessionDefinition,
    signal: sessionAbortSignal,
    getCredentials = null,
  } = props;
  let disposed = false;
  let disposal: Promise<void> | undefined;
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
    reportFailure: session.reportFailure,
    store: session.store,
    telemetryCollector: session.store.getState().telemetryCollector,
    infrastructure: Layer.empty,
    onDispose: () => session.release(),
  });
  const dispose = (): Promise<void> => {
    if (disposal !== undefined) return disposal;
    disposed = true;
    disposal = runtime.dispose();
    return disposal;
  };
  const abort = () => {
    void dispose().catch(() => undefined);
  };
  sessionAbortSignal?.addEventListener('abort', abort, { once: true });
  if (sessionAbortSignal?.aborted) abort();
  const assertNotFailed = () => {
    const state = session.store.getState();
    if (state.status === 'failed') throw state.failure;
  };
  let controls:
    | {
        snapshot(): unknown;
        readSubmissions(
          request: ISubmissionRequest,
        ): Promise<readonly ISubmission[]>;
        stage(contractName: string, payload: unknown): unknown;
        resume(): Promise<void>;
        suspend(): Promise<void>;
        pushNow(): Promise<{ status: 'empty' | 'pushed' }>;
        clearAuthentication(): Promise<void>;
      }
    | undefined;
  try {
    if (disposed) throw makeZerospinError('native-session-disposed');
    await runtime.initialize(({ execution, signal }) =>
      Effect.gen(function* () {
        yield* Effect.addFinalizer(() =>
          Effect.sync(() =>
            sessionAbortSignal?.removeEventListener('abort', abort),
          ),
        );

        // 2 — Preflight both files before writable access. The replica also checks
        // the Node's identity and checkpoint before provisioning.
        let attachment = new AbortController();
        let subscription: { detach(): void } | undefined;
        const active = () => !signal.aborted && !attachment.signal.aborted;
        const isAttached = () => active() && subscription !== undefined;
        const originatingCommands = new Map<string, string>();
        const observer = makeSessionFailureObserver({
          isCurrent: active,
          originatingCommands,
          reportFailure: session.reportFailure,
          recognizeFailure: (commandName, failure) =>
            execution.runSync(
              resolveSessionFailure(sessionDefinition, commandName, failure),
            ),
        });
        const owner = yield* openAggregateNativeNodeOwner({
          request,
          sessionDefinition,
          claims,
          configuration,
          getCredentials,
          signal,
          onSynchronizationBlocked: state => {
            // Command admission failures must follow their allocation through the subscription.
            if (isAttached() && state.admissionRejection === null) {
              observer.observeNodeState(state);
            }
          },
        });
        const replica = yield* openPersistentAggregateReplica({
          sessionDefinition,
          claims,
          owner,
          signal,
        });
        const { node, authentication, synchronization } = owner;

        // 3 — Ask the Node for coverage of every unresolved original. Only missing
        // retention coordinates require another outbox delivery.
        const prepareCommand = (
          row: typeof replica.dbConfig.schema.commands.$inferSelect,
        ) =>
          decodeRetainedAggregateSessionCommand(row, {
            definition: sessionDefinition,
            identity: owner.definition.identity,
            sessionId: replica.sessionId,
          });
        const recoveryRequests = () =>
          replica
            .readPending()
            .map(row => execution.runSync(prepareCommand(row)));
        const handoff = yield* makeSessionCommandHandoff<
          typeof replica.dbConfig.schema.commands.$inferSelect,
          IAggregateNodeCommand,
          unknown
        >({
          reportFailure: session.reportFailure,
          readPending: () => replica.readPending(true),
          prepare: prepareCommand,
          attachment: () => {
            const attached = subscription;
            const state = session.store.getState();
            const expectedNodeId = state.nodeState?.nodeId;
            if (
              attached === undefined ||
              !active() ||
              node.status().blockedWork ||
              state.initialized === null ||
              expectedNodeId === undefined
            ) {
              return null;
            }
            const isCurrent = () =>
              active() &&
              subscription === attached &&
              session.store.getState().nodeState?.nodeId === expectedNodeId;
            const check = () => {
              if (!isCurrent()) throw makeZerospinError('node-tab-detached');
            };
            return {
              isCurrent,
              subscriber: async () =>
                makeOutboxSubscriber({
                  schema: Schema.toType(AggregateNodeCommandSchema),
                  check,
                  receive: rows =>
                    receiveCommandRows({
                      rows,
                      expectedNodeId,
                      node,
                      check,
                      synchronization,
                    }),
                }),
            };
          },
          isActive: () => {
            const state = session.store.getState();
            return (
              isAttached() &&
              state.initialized !== null &&
              state.nodeState?.blockedWork !== true &&
              state.nodeState?.authentication !== 'signed-out'
            );
          },
          context: execution.runSync(Effect.context<unknown>()),
          // Resuming handoff must not rearm a reported command failure.
          originating: () => {},
          changed: () => {},
        });
        const receiver = yield* makeAggregateReplicaReceiver({
          session,
          sessionId: replica.sessionId,
          replica,
          execution,
          stagedCommandOutbox: handoff,
          originatingCommands,
          observer,
          current: active,
          boundClaims: claims,
        });
        const publish = () => {
          // A terminal failure retires execution before publishing its cause.
          if (
            disposed ||
            (!isAttached() && session.store.getState().status !== 'failed')
          ) {
            return;
          }
          try {
            changed();
          } catch (error) {
            console.error('Cannot publish native session snapshot', error);
          }
        };
        // SQLite notifies before the receiver publishes its checkpoint. Publish
        // from the Session store after installation and from stage after commit.
        yield* Effect.acquireRelease(
          Effect.sync(() =>
            session.store.subscribe((state, previous) => {
              if (
                state.nodeState !== previous.nodeState ||
                state.failure !== previous.failure ||
                state.status !== previous.status
              ) {
                publish();
              }
            }),
          ),
          unsubscribe => Effect.sync(unsubscribe),
        );
        // Drain Node deliveries before the replica client closes.
        yield* Effect.addFinalizer(() =>
          Effect.gen(function* () {
            const stopped = yield* Effect.exit(
              Effect.promise(() => synchronization.stop()),
            );
            const handedOff = yield* Effect.exit(handoff.dispose);
            const closed = yield* Effect.exit(
              Effect.promise(() => node.close()),
            );
            for (const exit of [stopped, handedOff, closed]) {
              if (Exit.isFailure(exit)) {
                return yield* Effect.failCause(exit.cause);
              }
            }
          }),
        );

        // 4 — The initial snapshot reconciles originals saved before shutdown.
        // Only submissions staged during this lifetime can report a failure.
        const detach = () => {
          attachment.abort(makeZerospinError('node-tab-detached'));
          subscription?.detach();
          subscription = undefined;
          handoff.reset();
        };
        const subscribe = async (attaching: AbortSignal) => {
          receiver.beginAttachment();
          const attached = await node.subscribe(
            {
              sessionId: replica.sessionId,
              requests: () => (attaching.aborted ? [] : recoveryRequests()),
              view: async delivery => {
                if (attaching.aborted) return;
                const result = receiver.view(delivery);
                if (result === 'gap' || attaching.aborted) return result;
                // Installation releases covered waits first. Admission rejection
                // blocks handoff of later edits that are still in the replica.
                if (
                  delivery.state.blockedWork &&
                  delivery.state.admissionRejection !== null
                ) {
                  handoff.rejectPending(
                    makeZerospinError('outbox-source-inactive'),
                  );
                }
              },
              reset: async options => {
                if (!attaching.aborted) await receiver.reset(options);
              },
            },
            attaching,
          );
          if (attaching.aborted) {
            attached.detach();
            throw makeZerospinError('node-tab-detached');
          }
          subscription = attached;
          void attached.closed.then(end => {
            if (!attaching.aborted && end._tag === 'Failed') {
              session.reportFailure({ origin: 'session', error: end.cause });
            }
          });
          handoff.observe();
          publish();
        };
        // Abort an in-flight capture as well as detaching a ready subscription.
        signal.addEventListener('abort', detach, { once: true });
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => signal.removeEventListener('abort', detach)),
        );
        yield* Effect.promise(() => subscribe(attachment.signal));
        controls = {
          snapshot() {
            const { status, initialized, nodeState, failure } =
              session.store.getState();
            if (disposed || status === 'failed') {
              return {
                initialized: false,
                resources: {},
                node: null,
                failure:
                  failure === null ? null : prettyUnknownFailure(failure),
              };
            }
            // Live Node status can already contain a rejection for a later checkpoint.
            return {
              initialized: isAttached() && initialized !== null,
              resources: mapValues(sessionDefinition.models, model =>
                replica.db
                  .select()
                  .from(model.drizzleSchema)
                  .all()
                  .map(row => makeResourceFromEncodedRow(row, model)),
              ),
              node: {
                ...nodeState,
                uncertainHandoffs: replica.readPending(true).length,
              },
              failure: failure?.message ?? nodeState?.failure?.message ?? null,
            };
          },
          async readSubmissions(request) {
            const attached = subscription;
            if (disposed || !isAttached()) {
              throw makeZerospinError('native-session-unavailable');
            }
            const submissions = await node.readSubmissions(request);
            if (disposed || !isAttached() || attached !== subscription) {
              throw makeZerospinError('native-session-unavailable');
            }
            return submissions;
          },
          stage(contractName, payload) {
            assertNotFailed();
            if (
              !isAttached() ||
              session.store.getState().initialized === null
            ) {
              throw makeZerospinError('native-session-unavailable');
            }
            const result = stageAggregateSessionCommand({
              session,
              contractName,
              payload: Schema.decodeUnknownSync(
                Schema.Record(Schema.String, Schema.Unknown),
              )(payload),
            });
            if (result._tag === 'Success') {
              originatingCommands.set(
                sessionSubmissionKey(result.success),
                contractName,
              );
              handoff.observe();
              publish();
            }
            return result._tag === 'Failure'
              ? result
              : {
                  _tag: 'Success',
                  success: {
                    sessionId: result.success.sessionId,
                    sessionIndex: result.success.sessionIndex,
                  },
                };
          },
          async resume() {
            assertNotFailed();
            if (disposed) throw makeZerospinError('native-session-disposed');
            detach();
            attachment = new AbortController();
            const resuming = attachment.signal;
            await synchronization.stop();
            resuming.throwIfAborted();
            await authentication.resume(owner.definition.identity);
            const verified = await authentication
              .authenticateFresh(resuming)
              .catch(async error => {
                if (resuming.aborted || !isZerospinError(error)) throw error;
                if (error.code === 'session-access-revoked') {
                  try {
                    owner.retireBinding();
                  } finally {
                    session.reportFailure({ origin: 'session', error });
                  }
                } else if (
                  session.store.getState().initialized !== null &&
                  (error.code === 'session-access-expired' ||
                    error.code === 'session-access-unavailable' ||
                    isRenewalUnavailable(error.code))
                ) {
                  // Restore only the cached attachment. A signed-out Session needs successful authentication first.
                  node.connectionState('offline', error);
                  await subscribe(resuming);
                }
                throw error;
              });
            await node.authenticated(
              verified.identity,
              () => !resuming.aborted,
            );
            resuming.throwIfAborted();
            await synchronization.enable();
            resuming.throwIfAborted();
            await subscribe(resuming);
            resuming.throwIfAborted();
            await synchronization.resume(verified);
          },
          async suspend() {
            assertNotFailed();
            detach();
            await synchronization.stop();
          },
          async pushNow() {
            assertNotFailed();
            if (!isAttached()) {
              throw makeZerospinError('native-session-unavailable');
            }
            const pushing = attachment.signal;
            handoff.observe();
            for (const row of replica.readPending(true)) {
              await handoff.waitForRetention(row.sessionIndex);
              // Suspension can follow installation before this continuation runs.
              pushing.throwIfAborted();
            }
            return synchronization.push(true);
          },
          async clearAuthentication() {
            assertNotFailed();
            detach();
            try {
              const { nodeState } = session.store.getState();
              session.store.setState({
                status: 'initializing',
                initialized: null,
                nodeState: nodeState
                  ? {
                      ...nodeState,
                      authentication: 'signed-out',
                      blockedWork: true,
                      admissionRejection: null,
                    }
                  : null,
              });
            } catch (error) {
              console.error('Cannot withhold native session capability', error);
            }
            authentication.clear();
            await synchronization.stop();
            await node.clearAuthentication();
          },
        };

        // 5 — Local readiness can survive an unavailable connection. The Node
        // reports synchronization state through its subscription.
        yield* Effect.promise(() =>
          synchronization.resume(owner.firstAdmission).catch(() => undefined),
        );
      }),
    );
    if (controls === undefined || disposed) {
      throw makeZerospinError('native-session-disposed');
    }
    return { ...controls, dispose };
  } catch (error) {
    sessionAbortSignal?.removeEventListener('abort', abort);
    try {
      await dispose();
    } catch (cleanupError) {
      console.error('Cannot complete native startup cleanup', cleanupError);
    }
    throw error;
  }
}
