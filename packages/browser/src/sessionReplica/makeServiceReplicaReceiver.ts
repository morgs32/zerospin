import type { ISessionId } from '@zerospin/core/aggregateSession/types';
import { assertSessionClaims } from '@zerospin/core/identity/assertSessionClaims';
import { sessionNodeState } from '@zerospin/core/Node/sessionNodeState';
import type { IServiceNodeDelivery } from '@zerospin/core/Node/types';
import type { IInstalledNodeView } from '@zerospin/core/Node/validateNodeDelivery';
import { hasServiceNodeCheckpoint } from '@zerospin/core/ServiceNode/hasServiceNodeCheckpoint';
import { ServiceNodeCommandCoverageSchema } from '@zerospin/core/ServiceNode/ServiceNodeCommandSchema';
import type {
  IServiceNodeCommand,
  IServiceNodeIdentity,
} from '@zerospin/core/ServiceNode/types';
import { installServiceNodeView } from '@zerospin/core/serviceSession/installServiceNodeView';
import type {
  IInitializedServiceSession,
  IServiceSession,
  IServiceSessionDefinition,
} from '@zerospin/core/serviceSession/types';
import type { ISessionExecution } from '@zerospin/core/sessionExecution/types';
import {
  isZerospinError,
  makeZerospinError,
  mapParseError,
} from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { type makeSessionFailureObserver } from '../Node/makeSessionFailureObserver.ts';
import type { IStagedCommandRecovery } from '../stagedCommandJournal/recoverStagedCommands.ts';

import type { openServiceReplica } from './openServiceReplica.ts';
import type { IServiceReplica } from './replicaConnection.ts';
import { validateServiceNodeDeliveryEnvelope } from './validateNodeDeliveryEnvelope.ts';

/** Commit through core transactions, then publish this replica's capability and progress. */
export const makeServiceReplicaReceiver = Effect.fn(
  'makeServiceReplicaReceiver',
)(function* <D extends IServiceSessionDefinition>(props: {
  session: IServiceSession<D, D['models'], unknown>;
  sessionId: ISessionId;
  replica: Effect.Success<ReturnType<typeof openServiceReplica<D, unknown>>>;
  execution: ISessionExecution<unknown>;
  stagedCommandOutbox: {
    pendingCount(): number;
    installed(sessionIndex: number): void;
    wake(): void;
    reset(): void;
  };
  originatingCommands: Map<string, string>;
  recovery?:
    | IStagedCommandRecovery<
        IServiceNodeCommand,
        NonNullable<
          (typeof ServiceNodeCommandCoverageSchema.Type)['resolution']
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
    boundClaims,
    replica,
    observer,
    originatingCommands,
    recovery,
    onAuthenticatedClaims,
  } = props;
  const { definition, dbConfig, db, models, serviceSessionLockKey } = replica;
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
  let prepared: IInitializedServiceSession<
    D['models'],
    D['claimsSchema']['Type']
  > | null = null;
  let boundIdentity: IServiceNodeIdentity | undefined;
  const getEncodedClaims = () => {
    if (boundIdentity === undefined) {
      throw makeZerospinError('service-session-not-ready');
    }
    return structuredClone(boundIdentity.claims);
  };
  let installed: IInstalledNodeView<IServiceNodeDelivery> | undefined;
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
    IServiceReplica,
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
     * Accept a ServiceNode delivery only for this replica's active lifetime.
     * 1. Decode the envelope, command coverage and authenticated claims.
     * 2. Check recovery evidence and bound claims before installation.
     * 3. Publish usable state and report final resolutions after commit.
     */
    view: input => {
      if (!current()) return;
      return execution.runSync(
        Effect.gen(function* () {
          // 1 — Reject malformed deliveries before notifying the claims observer.
          yield* validateServiceNodeDeliveryEnvelope(input);
          const commandCoverage = yield* Schema.decodeUnknownEffect(
            Schema.Array(ServiceNodeCommandCoverageSchema),
          )(input.commandCoverage, { onExcessProperty: 'error' }).pipe(
            mapParseError({
              code: 'session-snapshot-pending-partition-invalid',
              prefix: 'Invalid ServiceNode command coverage',
            }),
          );
          const delivery = { ...input, commandCoverage };
          const metadata = delivery.metadata;
          if (!hasServiceNodeCheckpoint(metadata)) {
            return yield* makeZerospinError(
              'node-execution-checkpoint-invalid',
            );
          }
          const identity = delivery.identity;
          if (
            identity.systemName !== definition.systemName ||
            identity.serviceName !== definition.serviceName ||
            identity.serviceVersion !== definition.serviceVersion ||
            identity.sessionName !== definition.sessionName ||
            identity.actorName !== definition.actorName ||
            identity.actorVersion !== definition.actorVersion ||
            (boundIdentity !== undefined && !isEqual(boundIdentity, identity))
          ) {
            return yield* makeZerospinError(
              'session-snapshot-identity-conflict',
            );
          }
          const encodedClaims = structuredClone(identity.claims);
          const decodedClaims = Object.freeze(
            yield* Schema.decodeUnknownEffect(definition.claimsSchema)(
              structuredClone(encodedClaims),
            ).pipe(
              mapParseError({
                code: 'session-claims-mismatch',
                prefix: 'Invalid ServiceNode claims',
              }),
            ),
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
                  checkpointIndex: metadata.serviceIndex,
                },
              })
            : undefined;
          yield* Effect.try({
            try: () => {
              assertSessionClaims(boundClaims, decodedClaims);
              onAuthenticatedClaims?.(structuredClone(decodedClaims));
            },
            catch: cause => {
              if (isZerospinError(cause)) return cause;
              throw cause;
            },
          });
          if (!current()) return;

          const result = yield* installServiceNodeView({
            sessionId,
            db,
            definition,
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
          recovery?.bind(result.nodeId);
          if (awaitingReplay && delivery.state.synchronization === 'online') {
            awaitingReplay = false;
          }
          if (!current()) return;
          prepared = {
            sessionId,
            claims: decodedClaims,
            encodedClaims: Object.freeze(getEncodedClaims()),
            serviceName: definition.serviceName,
            serviceVersion: definition.serviceVersion,
            sessionName: definition.sessionName,
            serviceSessionLockKey,
            db,
            schema: dbConfig.schema,
            models,
            serviceIndex: metadata.serviceIndex,
            dispositionChainHash: metadata.dispositionChainHash,
          };
          publish(previous => ({
            ...previous,
            initialized:
              !awaitingReplay &&
              !delivery.state.blockedWork &&
              delivery.state.localAvailability === 'available'
                ? prepared
                : null,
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
        Effect.sync(() => {
          if (!current()) {
            return;
          }
          if (awaitingReplay && state.synchronization === 'online') {
            awaitingReplay = false;
          }
          const prior = session.store.getState().nodeState;
          publish(previous => ({
            ...previous,
            initialized:
              !awaitingReplay &&
              !state.blockedWork &&
              state.localAvailability === 'available'
                ? prepared
                : null,
            ...(prior == null
              ? {}
              : {
                  nodeState: {
                    ...prior,
                    ...sessionNodeState(state, sessionId),
                  },
                }),
          }));
          observeNodeState(state);
          if (!state.blockedWork && state.authentication !== 'signed-out') {
            stagedCommandOutbox.wake();
          }
        }),
      );
    },
    attachmentReady: () => {
      if (!current()) return;
      execution.runSync(
        Effect.sync(() => {
          if (!current()) return;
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
    getEncodedClaims,
    getOnCommandStaged: () =>
      installed === undefined ? undefined : recovery?.bind(installed.nodeId),
  };
});
export type IServiceReplicaReceiver<D extends IServiceSessionDefinition> =
  Effect.Success<ReturnType<typeof makeServiceReplicaReceiver<D>>>;
