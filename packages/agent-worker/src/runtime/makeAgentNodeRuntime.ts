import type { IAgentRelease } from '@zerospin/core/agent/AgentReleaseSchema';
import {
  AgentWakeDeadlineError,
  makeAgentViewMaterialization,
} from '@zerospin/core/agent/materializeAgentView';
import type { IAnyContracts } from '@zerospin/core/contracts/types';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { withSavepoint } from '@zerospin/core/drizzle/withSavepoint';
import type { IOwnerReleaseLayer } from '@zerospin/core/execution/ownerReleaseLayer';
import { provideReleaseLayer } from '@zerospin/core/execution/provideReleaseLayer';
import type { IEncodedResourceShape } from '@zerospin/core/models/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import { dropAgentMaterializedTables } from '@zerospin/system-worker/agentNodeRepo/agentMaterializedTables';
import { agentNodeRepoDbConfig } from '@zerospin/system-worker/agentNodeRepo/agentNodeRepoDbConfig';
import {
  agentNodeOperation,
  type IAgentNodeDelivery,
  type IAgentNodeExposedCommand,
  type IAgentNodeSubscriber,
  type IExpectedAgentInstallation,
} from '@zerospin/system-worker/agentNodeRepo/agentNodeRuntimeTypes';
import type { IWakeRegistry } from '@zerospin/system-worker/makeWakeRegistry/makeWakeRegistry';
import { asc, eq } from 'drizzle-orm';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';
import * as Semaphore from 'effect/Semaphore';
import { isEqual } from 'es-toolkit';

export type IAgentNodeHead<SOURCE> = Readonly<{
  source: SOURCE;
  index: number;
  dispositionChainHash: string;
}>;
type ISelectedCommand = IAgentNodeExposedCommand & Readonly<{ index: number }>;
export type IAgentNodeStorage<SOURCE, R> = {
  readHead(
    connection?: Pick<IDb, 'select'>,
  ): IAgentNodeHead<SOURCE> | undefined;
  writeHead(tx: ITx, head: IAgentNodeHead<SOURCE>): void;
  hasPending(connection?: Pick<IDb, 'select'>): boolean;
  discardInstallation(tx: ITx): void;
  drain(agentVersion: number): Effect.Effect<void, unknown, R>;
  enqueue(
    tx: ITx,
    source: SOURCE,
    input: Pick<
      IAgentNodeDelivery,
      'commandName' | 'contractVersion' | 'payload' | 'agentVersion'
    >,
  ): Effect.Effect<number, unknown>;
  decodePage(
    input: unknown,
  ): Effect.Effect<
    { rows: readonly ISelectedCommand[]; lastIndex: number },
    unknown
  >;
};
const { schema, tables } = agentNodeRepoDbConfig;

/** Selected resources, callback progress, wakes and complete emitted commands commit together. */
export function makeAgentNodeRuntime<
  SOURCE extends { agentVersion: number },
  E,
  R,
>(props: {
  db: IDb;
  aggregateId?: string;
  agentRelease: IAgentRelease | undefined;
  ownerRelease:
    | { contracts: IAnyContracts; layer?: IOwnerReleaseLayer }
    | undefined;
  installation: IExpectedAgentInstallation;
  source: SOURCE | undefined;
  storage: IAgentNodeStorage<SOURCE, R>;
  wakeRegistry: IWakeRegistry;
  checkInstallation(
    installation: IExpectedAgentInstallation,
  ): Effect.Effect<void | number, unknown>;
  activateAgentVersion(agentVersion: number): Effect.Effect<void, E, R>;
  captureSnapshot(): Effect.Effect<
    IAgentNodeHead<SOURCE> & { resources: readonly IEncodedResourceShape[] },
    E,
    R
  >;
  readPublishedOwnerIndex(): Effect.Effect<number, E, R>;
  nodeFanoutSubscriber(): IAgentNodeSubscriber;
}) {
  const {
    db,
    agentRelease: agent,
    ownerRelease,
    source,
    storage,
    wakeRegistry,
    readPublishedOwnerIndex,
    nodeFanoutSubscriber,
  } = props;
  const materialization =
    agent === undefined || ownerRelease === undefined
      ? undefined
      : makeAgentViewMaterialization(agent, ownerRelease.contracts);
  const advanceGate = Semaphore.makeUnsafe(1);
  let enrolled = false;
  let waitingForPublication = false;
  const currentIndex = () => storage.readHead()?.index ?? 0;
  const matches = (other: SOURCE) => isEqual(source, other);
  const binding = props.installation;
  const readState = (connection: Pick<IDb, 'select'> = db) =>
    connection.select().from(schema.initializationState).get();
  const isCurrent = (state: ReturnType<typeof readState>) =>
    state !== undefined &&
    isEqual(
      Effect.runSync(tables.initializationState.decodeRow(state)).binding,
      binding,
    );
  const getReadyAgentVersion = (connection: Pick<IDb, 'select'> = db) => {
    const state = readState(connection);
    return state?.status === 'ready' && isCurrent(state)
      ? state.agentVersion
      : undefined;
  };
  // SystemRepo retires admission on removal. The Node only discards its own installation.
  const beginInstallation = makeTx('AgentNodeRepo.beginInstallation')(
    function* (tx: ITx, removedAgentVersion?: number) {
      const state = readState(tx);
      const agentVersion = removedAgentVersion ?? source?.agentVersion;
      const nextBinding = removedAgentVersion === undefined ? binding : null;
      if (agentVersion === undefined) {
        if (nextBinding !== null) {
          return yield* makeZerospinError('agent-owner-unavailable');
        }
        if (state === undefined || state.status === 'stopped') return state;
        return yield* makeZerospinError(
          'agent-node-retirement-version-required',
        );
      }
      if (!Number.isSafeInteger(agentVersion) || agentVersion < 1) {
        return yield* makeZerospinError('agent-node-producer-version-conflict');
      }
      if (state !== undefined) {
        if (
          agentVersion === state.agentVersion &&
          (nextBinding === null ? state.status === 'stopped' : isCurrent(state))
        ) {
          return state;
        }
        if (
          agentVersion < state.agentVersion ||
          (agentVersion === state.agentVersion && nextBinding !== null)
        ) {
          return yield* makeZerospinError(
            'agent-node-producer-version-conflict',
          );
        }
      }
      const row = yield* tables.initializationState.encodeRow({
        singletonId: 1,
        agentVersion,
        binding: Schema.decodeUnknownSync(Schema.Json)(nextBinding),
        status: nextBinding === null ? 'stopped' : 'initializing',
        error: null,
        materializedTables: [],
      });
      dropAgentMaterializedTables(tx);
      storage.discardInstallation(tx);
      tx.delete(schema.pendingAgentWakes).run();
      tx.delete(schema.pendingAgentCommands).run();
      tx.delete(schema.producerPosition).run();
      tx.delete(schema.initializationState).run();
      tx.insert(schema.initializationState).values(row).run();
      return row;
    },
  );
  const checkSelectionOrStop = Effect.fn('AgentNodeRepo.checkSelectionOrStop')(
    function* () {
      const removed = yield* props.checkInstallation(binding);
      if (typeof removed !== 'number') return true;
      yield* beginInstallation(db, removed);
      return false;
    },
  );
  const activateProducer = Effect.fn('AgentNodeRepo.activateProducer')(
    function* (agentVersion: number) {
      if (!(yield* checkSelectionOrStop())) {
        return yield* makeZerospinError('agent-node-producer-version-conflict');
      }
      yield* props.activateAgentVersion(agentVersion);
    },
  );
  const pendingInstallation = () => {
    const state = readState();
    return state?.status === 'initializing' && isCurrent(state);
  };
  const installSnapshot = Effect.fn('AgentNodeRepo.installSnapshot')(function* (
    agentVersion: number,
  ) {
    if (!materialization) {
      return yield* makeZerospinError('agent-owner-unavailable');
    }
    const snapshot = yield* props.captureSnapshot();
    if (!matches(snapshot.source)) {
      return yield* makeZerospinError('agent-node-source-version-mismatch');
    }
    yield* makeTx('AgentNodeRepo.commitSnapshot')(function* (tx) {
      const current = readState(tx);
      if (
        current?.agentVersion !== agentVersion ||
        current.status !== 'initializing' ||
        !isCurrent(current)
      ) {
        return yield* makeZerospinError('agent-node-checkpoint-conflict');
      }
      const installation = yield* Effect.exit(
        withSavepoint({
          tx,
          program: ({ tx }) =>
            Effect.sync(() => materialization.install(tx, snapshot.resources)),
        }),
      );
      if (Exit.isFailure(installation)) {
        const error = installation.cause.reasons.find(
          reason =>
            Cause.isDieReason(reason) &&
            reason.defect instanceof AgentWakeDeadlineError,
        );
        if (error === undefined || !Cause.isDieReason(error)) {
          return yield* Effect.failCause(installation.cause);
        }
        tx.update(schema.initializationState)
          .set({
            status: 'initializationFailed',
            error: String(error.defect),
          })
          .run();
        return;
      }
      storage.writeHead(tx, snapshot);
      const installed = yield* tables.initializationState.encodeRow({
        singletonId: 1,
        agentVersion,
        binding: Schema.decodeUnknownSync(Schema.Json)(binding),
        status: 'initializing',
        error: null,
        materializedTables: materialization.definitions,
      });
      tx.update(schema.initializationState).set(installed).run();
    })(db).pipe(wakeRegistry.commitWithRecovery);
  });
  const finishInstallation = Effect.fn('AgentNodeRepo.finishInstallation')(
    function* () {
      if (!pendingInstallation()) return;
      if (!source) return yield* makeZerospinError('agent-owner-unavailable');
      // A matching checkpoint proves that rows and wakes already committed, even for an empty snapshot.
      const head = storage.readHead();
      if (!head || !matches(head.source)) {
        yield* installSnapshot(source.agentVersion);
        if (!pendingInstallation()) return;
      }
      yield* activateProducer(source.agentVersion);
      db.update(schema.initializationState).set({ status: 'ready' }).run();
      enrolled = false;
    },
  );
  const receive = Effect.fn('AgentNodeRepo.receive')(function* (
    inputSource: SOURCE,
    agentVersion: number | undefined,
    delivery: unknown,
  ) {
    if (!matches(inputSource)) {
      return yield* makeZerospinError('agent-node-source-version-mismatch');
    }
    if (agentVersion === undefined || getReadyAgentVersion() !== agentVersion) {
      return yield* makeZerospinError('agent-node-initialization-required');
    }
    const page = yield* storage.decodePage(delivery);
    // Each selected delta commits its view, derived wakes and new checkpoint together.
    for (const command of page.rows) {
      yield* makeTx('AgentNodeRepo.applySelectedDelta')(function* (tx) {
        const head = storage.readHead(tx);
        if (
          getReadyAgentVersion(tx) !== agentVersion ||
          head === undefined ||
          !matches(head.source) ||
          agent === undefined ||
          materialization === undefined
        ) {
          return yield* makeZerospinError('agent-node-checkpoint-conflict');
        }
        if (command.index > page.lastIndex) {
          return yield* makeZerospinError('agent-node-page-invalid');
        }
        if (command.index <= head.index) {
          if (
            command.index === head.index &&
            command.dispositionChainHash !== head.dispositionChainHash
          ) {
            return yield* makeZerospinError('agent-node-checkpoint-conflict');
          }
          return;
        }
        if (command.index !== head.index + 1) {
          return yield* makeZerospinError('session-replay-gap');
        }
        materialization.applyDelta(tx, command.delta);
        // Even a refusal or successful no-op confirms this command's final selected state.
        if (command.pushIndex !== undefined) {
          tx.delete(schema.pendingAgentCommands)
            .where(eq(schema.pendingAgentCommands.pushIndex, command.pushIndex))
            .run();
        }
        storage.writeHead(tx, {
          source: head.source,
          index: command.index,
          dispositionChainHash: command.dispositionChainHash,
        });
      })(db).pipe(wakeRegistry.commitWithRecovery);
    }
  });
  const catchUpToOwner = Effect.fn('AgentNodeRepo.catchUpToOwner')(
    function* () {
      const through = yield* readPublishedOwnerIndex();
      if (enrolled && currentIndex() >= through) return true;
      // Only the Agent VersionChain can say which selected changes it has published.
      const subscriber = nodeFanoutSubscriber();
      yield* Effect.promise(() =>
        enrolled ? subscriber.catchup() : subscriber.subscribe(),
      ).pipe(Effect.flatMap(readRpcEnvelope), agentNodeOperation);
      enrolled = true;
      return currentIndex() >= through;
    },
  );
  const synchronize = Effect.fn('AgentNodeRepo.synchronizeAndRunWakes')(
    function* (agentVersion: number) {
      if (
        agent !== undefined &&
        materialization !== undefined &&
        ownerRelease !== undefined &&
        source !== undefined
      ) {
        waitingForPublication = !(yield* catchUpToOwner());
        if (waitingForPublication) return;
        for (const scheduled of materialization.dueWakes(db, Date.now())) {
          // Projection catch-up can span cutover. Recheck before consuming the durable wake.
          if (!(yield* checkSelectionOrStop())) return;
          yield* makeTx('AgentNodeRepo.consumeWake')(function* (tx) {
            if (getReadyAgentVersion(tx) !== agentVersion) return;
            const pending = tx
              .select()
              .from(schema.pendingAgentCommands)
              .orderBy(asc(schema.pendingAgentCommands.pushIndex))
              .all();
            yield* materialization.consumeWake(tx, scheduled, {
              aggregateId: props.aggregateId,
              pending: yield* Effect.forEach(
                pending,
                tables.pendingAgentCommands.decodeRow,
              ),
              enqueue: Effect.fn(function* (tx, stage) {
                const pushIndex = yield* storage.enqueue(tx, source, {
                  commandName: stage.commandName,
                  contractVersion: stage.contractVersion,
                  payload: stage.payload,
                  agentVersion: agent.agentVersion,
                });
                const row = yield* tables.pendingAgentCommands.encodeRow({
                  ...stage,
                  pushIndex,
                });
                tx.insert(schema.pendingAgentCommands).values(row).run();
              }),
            });
          })(db).pipe(wakeRegistry.commitWithRecovery, program =>
            provideReleaseLayer(ownerRelease, program),
          );
        }
      }
    },
  );
  const advance = Effect.fn('AgentNodeRepo.advance')(function* () {
    const agentVersion = getReadyAgentVersion();
    if (agentVersion === undefined) return;
    const synchronization = yield* Effect.exit(synchronize(agentVersion));
    if (getReadyAgentVersion() !== agentVersion) return;
    if (!(yield* checkSelectionOrStop())) return;
    const delivery = yield* Effect.exit(storage.drain(agentVersion));
    if (Exit.isFailure(synchronization)) {
      return yield* Effect.failCause(
        Exit.isFailure(delivery)
          ? Cause.combine(synchronization.cause, delivery.cause)
          : synchronization.cause,
      );
    }
    if (Exit.isFailure(delivery)) {
      return yield* Effect.failCause(delivery.cause);
    }
  });
  wakeRegistry.register('agent', {
    readNextWakeAt: () => {
      const ready = getReadyAgentVersion() !== undefined;
      // A due wake may already have been cancelled by the owner. Avoid retrying it in a loop.
      if (ready && waitingForPublication) return Date.now() + 1000;
      const deadline = ready
        ? db
            .select({ at: schema.pendingAgentWakes.at })
            .from(schema.pendingAgentWakes)
            .orderBy(asc(schema.pendingAgentWakes.at))
            .get()?.at
        : undefined;
      const retry =
        pendingInstallation() || (ready && (storage.hasPending() || !enrolled))
          ? Date.now() + 1000
          : undefined;
      return deadline === undefined
        ? (retry ?? null)
        : Math.min(deadline, retry ?? Infinity);
    },
    run: Effect.gen(function* () {
      if (!(yield* checkSelectionOrStop())) return;
      yield* finishInstallation();
      yield* advance();
    }).pipe(advanceGate.withPermits(1)),
  });
  return {
    initialize: (
      retryFailed = false,
      expectedBinding?: IExpectedAgentInstallation,
      removedAgentVersion?: number,
    ) =>
      Effect.gen(function* () {
        if (
          expectedBinding !== undefined &&
          !isEqual(expectedBinding, binding) &&
          !(
            expectedBinding === null &&
            removedAgentVersion === binding?.agentVersion
          )
        ) {
          return yield* makeZerospinError('agent-node-deployment-pending');
        }
        const state = yield* beginInstallation(db, removedAgentVersion).pipe(
          wakeRegistry.commitWithRecovery,
        );
        if (!state || state.status === 'stopped') return null;
        if (state.status === 'ready') {
          // An alarm may have activated first, or the prior initialize reply may have been lost.
          yield* activateProducer(state.agentVersion);
          return null;
        }
        if (state.status === 'initializationFailed') {
          if (!retryFailed) return state.error;
          yield* Effect.sync(() => {
            db.update(schema.initializationState)
              .set({ status: 'initializing', error: null })
              .run();
          }).pipe(wakeRegistry.commitWithRecovery);
        }
        yield* finishInstallation();
        return readState()?.error ?? null;
      }).pipe(
        advanceGate.withPermits(1),
        Effect.ensuring(wakeRegistry.reconcile().pipe(Effect.orDie)),
      ),
    receive,
    getReadyAgentVersion,
    getCurrentIndex: () =>
      getReadyAgentVersion() !== undefined ? currentIndex() : 0,
  };
}
