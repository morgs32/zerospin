import type { IAggregateNodeSnapshot } from '@zerospin/core/AggregateNode/AggregateNode';
import { AggregateNodeCommandCoverageSchema } from '@zerospin/core/AggregateNode/AggregateNodeCommandSchema';
import { hasAggregateNodeCheckpoint } from '@zerospin/core/AggregateNode/hasAggregateNodeCheckpoint';
import type {
  IAggregateNodeCommand,
  IAggregateNodeIdentity,
} from '@zerospin/core/AggregateNode/types';
import { installAggregateNodeView } from '@zerospin/core/aggregateSession/installAggregateNodeView';
import { makeInitializedAggregateSession } from '@zerospin/core/aggregateSession/makeInitializedAggregateSession';
import type {
  IAggregateSession,
  IAggregateSessionDefinition,
  ISessionId,
} from '@zerospin/core/aggregateSession/types';
import { assertAggregateSessionClaims } from '@zerospin/core/identity/sameSessionIdentity';
import { sessionNodeState } from '@zerospin/core/Node/sessionNodeState';
import type { IAggregateNodeDelivery } from '@zerospin/core/Node/types';
import type { IInstalledNodeView } from '@zerospin/core/Node/validateNodeDelivery';
import type { IAggregateSessionReplayRequirements } from '@zerospin/core/sessionExecution/requirements';
import type { ISessionExecution } from '@zerospin/core/sessionExecution/types';
import {
  isZerospinError,
  makeZerospinError,
  mapParseError,
} from '@zerospin/error';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { type makeSessionFailureObserver } from '../Node/makeSessionFailureObserver.ts';
import type { ISessionRuntimeServices } from '../sessionRuntime.ts';
import type { IStagedCommandRecovery } from '../stagedCommandJournal/recoverStagedCommands.ts';

import type { openAggregateReplica } from './openAggregateReplica.ts';
import type { IAggregateReplica } from './replicaConnection.ts';
import { validateAggregateNodeDeliveryEnvelope } from './validateNodeDeliveryEnvelope.ts';

function canUseLocalView(state: IAggregateNodeSnapshot['state']) {
  return (
    state.localAvailability === 'available' &&
    state.authentication !== 'signed-out' &&
    state.authentication !== 'rejected' &&
    (!state.blockedWork ||
      (state.synchronization === 'blocked' &&
        state.admissionRejection !== null))
  );
}

/** Commit through core transactions, then publish this replica's capability and progress. */
export const makeAggregateReplicaReceiver = Effect.fn(
  'makeAggregateReplicaReceiver',
)(function* <D extends IAggregateSessionDefinition>(props: {
  session: IAggregateSession<D>;
  standalone?: boolean;
  sessionId: ISessionId;
  replica: Effect.Success<ReturnType<typeof openAggregateReplica<D>>>;
  execution: ISessionExecution<
    ISessionRuntimeServices | IAggregateSessionReplayRequirements<D>
  >;
  stagedCommandOutbox: {
    pendingCount(): number;
    installed(sessionIndex: number): void;
    wake(): void;
    reset(): void;
  };
  originatingCommands: Map<string, string>;
  recovery?:
    | IStagedCommandRecovery<
        IAggregateNodeCommand,
        NonNullable<
          (typeof AggregateNodeCommandCoverageSchema.Type)['resolution']
        >
      >
    | undefined;
  observer: Pick<
    ReturnType<typeof makeSessionFailureObserver>,
    | 'observeCommand'
    | 'observeNodeState'
    | 'sharedWorkerConnectionFailed'
    | 'recoveryWarning'
  >;
  current(): boolean;
  boundClaims?: Readonly<Record<string, unknown>> | undefined;
  onAuthenticatedClaims?:
    | ((claims: Readonly<Record<string, unknown>>) => void)
    | undefined;
}) {
  const {
    session,
    sessionId,
    execution,
    stagedCommandOutbox,
    current,
    standalone = false,
    boundClaims,
    replica,
    observer,
    originatingCommands,
    recovery,
    onAuthenticatedClaims,
  } = props;
  const { definition, dbConfig, db } = replica;
  const { observeCommand, observeNodeState } = observer;
  const publish = (state: Parameters<typeof session.store.setState>[0]) => {
    if (!current()) return;
    try {
      session.store.setState(previous => {
        const next =
          typeof state === 'function'
            ? state(previous)
            : { ...previous, ...state };
        return {
          ...next,
          status:
            next.initialized !== null
              ? 'ready'
              : next.status === 'ready'
                ? 'initializing'
                : next.status,
        };
      });
    } catch (error) {
      console.error('Cannot publish committed session replica state', error);
    }
  };
  let prepared: ReturnType<typeof session.store.getState>['initialized'] = null;
  let boundIdentity: IAggregateNodeIdentity | undefined;
  let installed: IInstalledNodeView<IAggregateNodeDelivery> | undefined;
  let discardPending = false;
  let replaceCheckpoint = false;
  let awaitingReplay = false;
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      prepared = null;
      publish(previous => ({ ...previous, initialized: null }));
    }),
  );
  const receiver: Pick<
    IAggregateReplica,
    | 'beginAttachment'
    | 'view'
    | 'reset'
    | 'state'
    | 'attachmentReady'
    | 'recoveryWarning'
  > = {
    recoveryWarning: observer.recoveryWarning,
    beginAttachment: () => {
      if (installed) stagedCommandOutbox.reset();
      installed = undefined;
    },
    reset: async options => {
      if (!current()) return;
      prepared = null;
      installed = undefined;
      discardPending = options?.preservePending !== true;
      replaceCheckpoint = !discardPending;
      awaitingReplay = true;
      stagedCommandOutbox.reset();
      recovery?.reset({ preservePending: !discardPending });
      if (discardPending) {
        originatingCommands.clear();
      }
      publish(previous => ({
        ...previous,
        initialized: null,
        ...(previous.nodeState == null
          ? {}
          : {
              nodeState: {
                ...previous.nodeState,
                localAvailability: 'unavailable',
                synchronization: 'connecting',
                blockedWork: true,
              },
            }),
      }));
    },

    /*
     * Accept an AggregateNode delivery only for this replica's active lifetime.
     * 1. Decode the envelope, command coverage and authenticated claims.
     * 2. Check recovery evidence and bound claims before installation.
     * 3. Publish usable state and report final resolutions after commit.
     */
    view: input => {
      if (!current()) return;
      return execution.runSync(
        Effect.gen(function* () {
          // 1 — Reject malformed deliveries before notifying the claims observer.
          yield* validateAggregateNodeDeliveryEnvelope(input);
          const commandCoverage = yield* Schema.decodeUnknownEffect(
            Schema.Array(AggregateNodeCommandCoverageSchema),
          )(input.commandCoverage, { onExcessProperty: 'error' }).pipe(
            mapParseError({
              code: 'session-snapshot-pending-partition-invalid',
              prefix: 'Invalid AggregateNode command coverage',
            }),
          );
          const delivery = { ...input, commandCoverage };
          const metadata = delivery.metadata;
          if (!hasAggregateNodeCheckpoint(metadata)) {
            return yield* makeZerospinError(
              'node-execution-checkpoint-invalid',
            );
          }
          const identity = delivery.identity;
          if (
            identity.systemName !== definition.systemName ||
            identity.aggregateName !== definition.aggregateName ||
            identity.aggregateVersion !== definition.aggregateVersion ||
            identity.sessionName !== definition.sessionName ||
            identity.actorName !== definition.actorName ||
            identity.actorVersion !== definition.actorVersion ||
            identity.claims.aggregateId !== identity.aggregateId ||
            (boundIdentity !== undefined && !isEqual(boundIdentity, identity))
          ) {
            return yield* makeZerospinError(
              'session-snapshot-identity-conflict',
            );
          }
          const decodedClaims = yield* Schema.decodeUnknownEffect(
            definition.claimsSchema,
          )(identity.claims).pipe(
            mapParseError({
              code: 'session-claims-mismatch',
              prefix: 'Invalid AggregateNode claims',
            }),
          );

          // 2 — Validate the partition before claims publication. Commit it only after installation.
          const partition = recovery
            ? yield* recovery.partition({
                coverage: delivery.commandCoverage,
                checkpoint: {
                  nodeIndex: delivery.nodeIndex,
                  pushIndex: delivery.pushIndex,
                  outcomeIndex: delivery.outcomeIndex,
                  installed:
                    delivery._tag === 'Delta' &&
                    delivery.afterNodeIndex === installed?.afterNodeIndex
                      ? installed
                      : undefined,
                  checkpointIndex: metadata.aggregateIndex,
                },
              })
            : undefined;
          yield* Effect.try({
            try: () => {
              assertAggregateSessionClaims(boundClaims, decodedClaims);
              onAuthenticatedClaims?.(structuredClone(decodedClaims));
            },
            catch: cause => {
              if (isZerospinError(cause)) return cause;
              throw cause;
            },
          });
          if (!current()) {
            return;
          }

          const result = yield* installAggregateNodeView({
            standalone,
            db,
            definition,
            sessionId,
            installed,
            delivery:
              partition === undefined
                ? delivery
                : { ...delivery, commandCoverage: partition.current },
            discardPending,
            replaceCheckpoint,
          });
          if (!current()) return;
          if (result === 'gap') return result;

          // 3 — A replacement can have a complete local view while replay is pending.
          // Hold back the capability until recovery allows reads again.
          partition?.commit();
          boundIdentity ??= structuredClone(identity);
          discardPending = false;
          replaceCheckpoint = false;
          installed = result;
          const onCommandStaged = recovery?.bind(result.nodeId);
          if (awaitingReplay && delivery.state.synchronization === 'online') {
            awaitingReplay = false;
          }
          const aggregateId = delivery.identity.aggregateId;
          const initialized = yield* makeInitializedAggregateSession({
            sessionDefinition: definition,
            db,
            onCommandStaged,
            admitted: {
              sessionId,
              aggregateId,
              actorName: definition.actorName,
              actorVersion: definition.actorVersion,
              claims: decodedClaims,
            },
          });
          if (!current()) {
            return;
          }
          prepared = initialized;
          publish(previous => ({
            ...previous,
            ...(!awaitingReplay && canUseLocalView(delivery.state)
              ? { initialized }
              : { initialized: null }),
            aggregateIndex: metadata.aggregateIndex,
            dispositionChainHash: metadata.dispositionChainHash,
            pushIndex: delivery.pushIndex,

            nodeState: {
              ...sessionNodeState(delivery.state, sessionId),
              nodeId: delivery.metadata.nodeId,
              nodeIndex: delivery.nodeIndex,
              pushIndex: delivery.pushIndex,
              admittedThroughPushIndex:
                delivery.metadata.admittedThroughPushIndex,
              outcomeIndex: delivery.outcomeIndex,
              uncertainHandoffs: stagedCommandOutbox.pendingCount(),
              pushPaused: delivery.metadata.pushPaused,
            },
          }));
          for (const coverage of delivery.commandCoverage) {
            if (!current()) return;
            if (coverage.sessionId === sessionId && coverage.nodeId !== null) {
              stagedCommandOutbox.installed(coverage.sessionIndex);
            }
            if (coverage.resolution !== null) {
              observeCommand(coverage, coverage.resolution);
            }
          }
          observeNodeState(delivery.state);
          if (
            !delivery.state.blockedWork &&
            delivery.state.authentication !== 'signed-out'
          ) {
            stagedCommandOutbox.wake();
          }
          return;
        }),
      );
    },
    state: state => {
      if (!current()) return;
      execution.runSync(
        Effect.gen(function* () {
          if (!current()) {
            return;
          }
          if (awaitingReplay && state.synchronization === 'online') {
            awaitingReplay = false;
          }
          const previous = session.store.getState();
          const prior = previous.nodeState;
          const initialized =
            prepared !== null && !awaitingReplay && canUseLocalView(state)
              ? (previous.initialized ??
                (yield* makeInitializedAggregateSession({
                  sessionDefinition: definition,
                  db,
                  onCommandStaged: prepared.onCommandStaged,
                  admitted: {
                    sessionId: prepared.sessionId,
                    aggregateId: prepared.aggregateId,
                    actorName: definition.actorName,
                    actorVersion: definition.actorVersion,
                    claims: prepared.claims,
                  },
                })))
              : null;
          if (!current()) {
            return;
          }
          if (initialized === null) {
            publish(previous => ({
              ...previous,
              initialized: null,
              ...(prior == null
                ? {}
                : {
                    nodeState: {
                      ...prior,
                      ...sessionNodeState(state, sessionId),
                    },
                  }),
            }));
          } else {
            const metadata = db
              .select()
              .from(dbConfig.schema.sessionMetadata)
              .where(eq(dbConfig.schema.sessionMetadata.sessionId, sessionId))
              .get();
            if (metadata === undefined || prior == null) {
              return yield* makeZerospinError('session-metadata-missing');
            }
            publish(previous => ({
              ...previous,
              initialized,
              aggregateIndex: metadata.aggregateIndex,
              dispositionChainHash: metadata.dispositionChainHash,
              pushIndex:
                'pushIndex' in state && typeof state.pushIndex === 'number'
                  ? state.pushIndex
                  : prior.pushIndex,
              nodeState: { ...prior, ...sessionNodeState(state, sessionId) },
            }));
          }
          observeNodeState(state);
          if (!state.blockedWork && state.authentication !== 'signed-out') {
            stagedCommandOutbox.wake();
          }
        }),
      );
    },
    attachmentReady: () => {
      if (!current()) {
        return;
      }
      execution.runSync(
        Effect.sync(() => {
          if (!current()) {
            return;
          }
          const {
            nodeState: state,
            aggregateIndex,
            dispositionChainHash,
            pushIndex,
          } = session.store.getState();
          // The connector certifies replay readiness; Standalone needs no remote replay-complete.
          if (
            awaitingReplay &&
            prepared !== null &&
            state?.localAvailability === 'available' &&
            !state.blockedWork &&
            aggregateIndex !== null &&
            dispositionChainHash !== null &&
            pushIndex !== null
          ) {
            const initialized = prepared;
            awaitingReplay = false;
            publish(previous => ({
              ...previous,
              initialized,
              aggregateIndex,
              dispositionChainHash,
              pushIndex,
            }));
          }
          stagedCommandOutbox.wake();
        }),
      );
    },
  };
  return {
    ...receiver,
    // Replacement discards the previous producer's rows only when its first
    // view commits. Do not request coverage for them from the new producer.
    readSubscriptionRows: () => (discardPending ? [] : replica.readPending()),
    getIdentity: () => {
      if (boundIdentity === undefined) {
        throw makeZerospinError('aggregate-session-not-ready');
      }
      return structuredClone(boundIdentity);
    },
  };
});
export type IAggregateReplicaReceiver<D extends IAggregateSessionDefinition> =
  Effect.Success<ReturnType<typeof makeAggregateReplicaReceiver<D>>>;
