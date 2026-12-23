import type { IAgentRelease } from '@zerospin/core/agent/AgentReleaseSchema';
import { agentScheduleDbConfig } from '@zerospin/core/agent/agentScheduleDbConfig';
import { AgentDeadlineError } from '@zerospin/core/agent/compileCommandSchedules';
import { makeAgentViewMaterialization } from '@zerospin/core/agent/materializeAgentView';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { withSavepoint } from '@zerospin/core/drizzle/withSavepoint';
import { makeZerospinError } from '@zerospin/error';
import { dropAgentMaterializedTables } from '@zerospin/system-worker/agentRepo/agentMaterializedTables';
import {
  agentRepoDbConfig,
  type IAgentInputFailure,
} from '@zerospin/system-worker/agentRepo/agentRepoDbConfig';
import type {
  IAgentDelivery,
  IExpectedAgentInstallation,
} from '@zerospin/system-worker/agentRepo/agentRuntimeTypes';
import type { IEvaluatedAggregateCommand } from '@zerospin/system-worker/AggregateVersionChain/evaluatedAggregateCommand';
import type { IRecoveryRegistry } from '@zerospin/system-worker/makeRecoveryRegistry/makeRecoveryRegistry';
import type { IWakeRegistry } from '@zerospin/system-worker/makeWakeRegistry/makeWakeRegistry';
import type {
  IResourceBranchCheckpoint,
  IResourceBranchCursor,
  IResourceBranchPage,
} from '@zerospin/system-worker/resourceBranch/resourceBranch';
import type { IEvaluatedServiceCommand } from '@zerospin/system-worker/ServiceVersionChain/evaluatedServiceCommand';
import { asc, eq } from 'drizzle-orm';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';
import * as Semaphore from 'effect/Semaphore';
import { isEqual } from 'es-toolkit';

import {
  clearImport,
  makeAgentImport,
  readImportCursor,
} from './makeAgentImport.js';

export type IAgentHead<SOURCE> = Readonly<{
  source: SOURCE;
  index: number;
  dispositionChainHash: string;
}>;
type IAgentEvaluation = (
  | IEvaluatedAggregateCommand
  | IEvaluatedServiceCommand
) & {
  index: number;
  nextHash(previousDispositionChainHash: string): string;
};
export type IAgentStorage<SOURCE, R> = {
  readHead(connection?: Pick<IDb, 'select'>): IAgentHead<SOURCE> | undefined;
  hasPending(connection?: Pick<IDb, 'select'>): boolean;
  discardInstallation(tx: ITx): void;
  drain(agentVersion: number): Effect.Effect<void, unknown, R>;
  enqueue(
    tx: ITx,
    source: SOURCE,
    input: Pick<
      IAgentDelivery,
      'commandName' | 'contractVersion' | 'payload' | 'agentVersion'
    >,
  ): Effect.Effect<number, unknown>;
  decodePage(
    input: unknown,
  ): Effect.Effect<
    { rows: readonly IAgentEvaluation[]; lastIndex: number },
    unknown
  >;
};
const { schema, tables } = agentRepoDbConfig;
const { agentDeadlines } = agentScheduleDbConfig.schema;

export type IAgentRuntimeProps<E, R> = {
  db: IDb;
  installation: IExpectedAgentInstallation;
  wakeRegistry: IWakeRegistry;
  recoveryRegistry: IRecoveryRegistry;
  checkInstallation(
    installation: IExpectedAgentInstallation,
  ): Effect.Effect<void | number, unknown>;
  activateAgentVersion(agentVersion: number): Effect.Effect<void, E, R>;
  readPage(
    cursor: IResourceBranchCursor | null,
  ): Effect.Effect<IResourceBranchPage, E, R>;
  enroll(checkpoint: IResourceBranchCheckpoint): Effect.Effect<void, E, R>;
  retireSubscription(): Effect.Effect<void, E, R>;
  inputFailure(
    index: number,
    details: Pick<IAgentInputFailure, 'commandName' | 'resourceId' | 'message'>,
  ): IAgentInputFailure;
};

/** Project committed resources and enqueue due commands in producer order. */
export function makeAgentRuntime<SOURCE extends { agentVersion: number }, E, R>(
  props: IAgentRuntimeProps<E, R> & {
    agentRelease: IAgentRelease | undefined;
    source: SOURCE | undefined;
    storage: IAgentStorage<SOURCE, R>;
  },
) {
  const {
    checkInstallation,
    readPage,
    enroll,
    activateAgentVersion,
    db,
    installation: binding,
    agentRelease: agent,
    source,
    storage,
    wakeRegistry,
    recoveryRegistry,
    retireSubscription,
    inputFailure,
  } = props;
  const materialization =
    agent === undefined ? undefined : makeAgentViewMaterialization(agent);
  const importer = agent && makeAgentImport(agent);
  const advanceGate = Semaphore.makeUnsafe(1);
  const matches = (other: SOURCE) => isEqual(source, other);
  const readState = (connection: Pick<IDb, 'select'> = db) =>
    connection.select().from(schema.initializationState).get();
  const isCurrent = (state: ReturnType<typeof readState>) =>
    state !== undefined &&
    isEqual(
      Effect.runSync(tables.initializationState.decodeRow(state)).binding,
      binding,
    );
  const getActiveProducerVersion = (connection: Pick<IDb, 'select'> = db) => {
    const state = readState(connection);
    return state?.status === 'ready' && isCurrent(state)
      ? state.agentVersion
      : undefined;
  };
  /*
   * The Repo address survives an Agent upgrade. SystemRepo retires admission
   * separately, so this transaction replaces only local state.
   *
   * 1. Resolve the requested installation or removal.
   * 2. Resume a matching version and reject stale requests.
   * 3. Discard the previous view and producer data together.
   */
  const beginInstallation = makeTx('AgentRepo.beginInstallation')(function* (
    tx: ITx,
    removedAgentVersion?: number,
  ) {
    // 1 — A removal needs its version even when no executable remains.
    const state = readState(tx);
    const agentVersion = removedAgentVersion ?? source?.agentVersion;
    const nextBinding = removedAgentVersion === undefined ? binding : null;
    if (agentVersion === undefined) {
      if (nextBinding !== null) {
        return yield* makeZerospinError('agent-owner-unavailable');
      }
      if (state === undefined || state.status === 'stopped') return state;
      return yield* makeZerospinError('agent-node-retirement-version-required');
    }
    if (!Number.isSafeInteger(agentVersion) || agentVersion < 1) {
      return yield* makeZerospinError('agent-node-producer-version-conflict');
    }

    // 2 — An unchanged deployment keeps pending occurrences and frozen deliveries.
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
        return yield* makeZerospinError('agent-node-producer-version-conflict');
      }
    }

    // 3 — A successor starts a fresh push sequence and discards pending deliveries.
    const row = yield* tables.initializationState.encodeRow({
      singletonId: 1,
      agentVersion,
      binding: Schema.decodeUnknownSync(Schema.Json)(nextBinding),
      status: nextBinding === null ? 'stopped' : 'initializing',
      error: null,
      inputFailure: null,
      retirementPending: false,
      materializedTables: [],
    });
    clearImport(tx);
    dropAgentMaterializedTables(tx);
    storage.discardInstallation(tx);
    tx.delete(agentDeadlines).run();
    tx.delete(schema.producerPosition).run();
    tx.delete(schema.initializationState).run();
    tx.insert(schema.initializationState).values(row).run();
    return row;
  });
  const checkSelectionOrStop = Effect.fn('AgentRepo.checkSelectionOrStop')(
    function* () {
      const removed = yield* checkInstallation(binding);
      if (typeof removed !== 'number') return true;
      yield* beginInstallation(db, removed);
      return false;
    },
  );
  const phase = (connection: Pick<IDb, 'select'> = db) => {
    const state = readState(connection);
    return state && isCurrent(state) ? state.status : undefined;
  };
  const pendingInstallation = () => {
    const status = phase();
    return (
      status === 'initializing' ||
      status === 'enrolling' ||
      status === 'activating'
    );
  };

  /*
   * Save the page and cursor together. Only a complete import computes
   * deadlines. A failed callback rolls back the whole installed view and
   * pauses the installation, so a retry can start with corrected owner rows.
   */
  const importPage = makeTx('AgentRepo.importPage')(function* (
    tx: ITx,
    cursor: IResourceBranchCursor | null,
    page: IResourceBranchPage,
  ) {
    if (
      !agent ||
      !materialization ||
      !importer ||
      phase(tx) !== 'initializing' ||
      !isEqual(readImportCursor(tx), cursor)
    ) {
      return yield* makeZerospinError('agent-node-checkpoint-conflict');
    }
    const checkpoint = yield* importer.stagePage(tx, cursor, page);
    if (!checkpoint) return;
    const installation = yield* Effect.exit(
      withSavepoint({
        tx,
        program: ({ tx }) =>
          Effect.sync(() =>
            materialization.install(tx, importer.resources(tx), {
              index: checkpoint.caughtUpThrough,
              dispositionChainHash: checkpoint.dispositionChainHash,
            }),
          ),
      }),
    );
    clearImport(tx);
    if (Exit.isFailure(installation)) {
      const error = AgentDeadlineError.fromCause(installation.cause);
      if (!error) {
        return yield* Effect.failCause(installation.cause);
      }
      tx.update(schema.initializationState)
        .set({
          status: 'initializationFailed',
          error: String(error),
        })
        .run();
      return;
    }
    const installed = yield* tables.initializationState.encodeRow({
      singletonId: 1,
      agentVersion: agent.agentVersion,
      binding: Schema.decodeUnknownSync(Schema.Json)(binding),
      status: 'enrolling',
      error: null,
      inputFailure: null,
      retirementPending: false,
      materializedTables: materialization.definitions,
    });
    tx.update(schema.initializationState).set(installed).run();
  });

  const recordAcknowledgement = makeTx('AgentRepo.recordAcknowledgement')(
    function* (tx: ITx, expected: 'enrolling' | 'activating') {
      if (phase(tx) !== expected) {
        return yield* makeZerospinError('agent-node-checkpoint-conflict');
      }
      tx.update(schema.initializationState)
        .set({ status: expected === 'enrolling' ? 'activating' : 'ready' })
        .run();
    },
  );

  /*
   * The committed phase identifies the next call after eviction. Both remote
   * transitions are idempotent when a reply is lost.
   *
   * 1. Page the pinned owner through its inclusive checkpoint.
   * 2. Subscribe from that checkpoint, including an empty import.
   * 3. Recheck selection before switching producer authority.
   */
  const finishInstallation = Effect.fn('AgentRepo.finishInstallation')(
    function* () {
      if (!pendingInstallation()) return;
      if (!source) return yield* makeZerospinError('agent-owner-unavailable');

      // 1 — A late page cannot install resources for a replaced Agent.
      while (phase() === 'initializing') {
        const cursor = readImportCursor(db);
        const page = yield* readPage(cursor);
        if (!(yield* checkSelectionOrStop())) {
          return yield* makeZerospinError(
            'agent-node-producer-version-conflict',
          );
        }
        yield* importPage(db, cursor, page).pipe(
          wakeRegistry.commitWithRecovery,
        );
      }
      if (phase() === 'initializationFailed') return;
      const head = storage.readHead();
      if (!head || !matches(head.source)) {
        return yield* makeZerospinError('agent-node-checkpoint-conflict');
      }

      // 2 — A re-offered enrollment cannot rewind the owner subscription.
      if (phase() === 'enrolling') {
        yield* enroll({
          caughtUpThrough: head.index,
          dispositionChainHash: head.dispositionChainHash,
        });
        if (!(yield* checkSelectionOrStop())) {
          return yield* makeZerospinError(
            'agent-node-producer-version-conflict',
          );
        }
        yield* recordAcknowledgement(db, 'enrolling').pipe(
          wakeRegistry.commitWithRecovery,
        );
      }

      // 3 — Deadlines and frozen work stay dormant until activation is acknowledged.
      if (phase() !== 'activating' || !(yield* checkSelectionOrStop())) {
        return yield* makeZerospinError('agent-node-producer-version-conflict');
      }
      yield* activateAgentVersion(source.agentVersion);
      if (!(yield* checkSelectionOrStop())) {
        return yield* makeZerospinError('agent-node-producer-version-conflict');
      }
      yield* recordAcknowledgement(db, 'activating').pipe(
        wakeRegistry.commitWithRecovery,
      );
    },
  );

  // Retirement can lose its reply after the VersionChain deletes the cursor.
  // Retry independently of the still-active producer and fence a late reply.
  const needsRetirement = () => {
    const state = readState();
    return state?.retirementPending === true && isCurrent(state);
  };
  recoveryRegistry.register(
    'retireAgentSubscription',
    Effect.gen(function* () {
      if (!needsRetirement()) return;
      yield* retireSubscription();
      if (needsRetirement()) {
        db.update(schema.initializationState)
          .set({ retirementPending: false })
          .run();
      }
    }),
    needsRetirement,
  );

  /*
   * Each command commits independently. On an authored failure the savepoint
   * rolls back its rows and schedule, while the outer transaction records the
   * input stop and the obligation to retire the subscription.
   */
  const applyEvaluatedCommand = makeTx('AgentRepo.applyEvaluatedCommand')(
    function* (
      tx,
      agentVersion: number,
      command: IAgentEvaluation,
      predecessorHash: string,
    ) {
      const state = readState(tx);
      const head = storage.readHead(tx);
      if (
        state?.status !== 'ready' ||
        state.agentVersion !== agentVersion ||
        !isCurrent(state) ||
        head === undefined ||
        !matches(head.source) ||
        !materialization
      ) {
        return yield* makeZerospinError('agent-node-checkpoint-conflict');
      }
      if (state.inputFailure !== null) {
        return yield* makeZerospinError('agent-input-stopped');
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
      // Alarm scheduling can yield after page validation. Recheck the exact
      // predecessor in this transaction before applying the verified command.
      if (head.dispositionChainHash !== predecessorHash) {
        return yield* makeZerospinError('agent-node-checkpoint-conflict');
      }

      const applied = yield* Effect.exit(
        withSavepoint({
          tx,
          program: ({ tx }) =>
            materialization.applyEvaluatedCommand({ tx, command }),
        }),
      );
      if (Exit.isSuccess(applied)) return;
      const error = AgentDeadlineError.fromCause(applied.cause);
      if (!error) return yield* Effect.failCause(applied.cause);
      const { commandName, resourceId, message } = error;
      const failure = inputFailure(command.index, {
        commandName,
        resourceId,
        message,
      });
      const stopped = yield* tables.initializationState.encodeRow({
        ...(yield* tables.initializationState.decodeRow(state)),
        inputFailure: failure,
        retirementPending: true,
      });
      tx.update(schema.initializationState).set(stopped).run();
      return failure;
    },
  );

  const receive = Effect.fn('AgentRepo.receive')(function* (input: {
    agentVersion: number | undefined;
    delivery: unknown;
  }) {
    // Delivery can race the activation reply. Keep it pending until ready.
    const { agentVersion, delivery } = input;
    const state = readState();
    if (
      state?.status !== 'ready' ||
      state.agentVersion !== agentVersion ||
      !isCurrent(state)
    ) {
      return yield* makeZerospinError('agent-node-initialization-required');
    }
    if (state.inputFailure !== null) {
      return yield* makeZerospinError('agent-input-stopped');
    }
    const { rows, lastIndex } = yield* storage.decodePage(delivery);
    const head = storage.readHead();
    if (!head || !matches(head.source)) {
      return yield* makeZerospinError('agent-node-checkpoint-conflict');
    }

    // Archive rollover can split a retry into pages ending before our
    // checkpoint. Verify each page and compare the head when it appears.
    const first = rows[0];
    if (!first || first.index > head.index + 1) {
      return yield* makeZerospinError('session-replay-gap');
    }
    let previousHash =
      first.index === head.index + 1 ? head.dispositionChainHash : undefined;
    for (const [offset, command] of rows.entries()) {
      if (command.index > lastIndex) {
        return yield* makeZerospinError('agent-node-page-invalid');
      }
      if (command.index !== first.index + offset) {
        return yield* makeZerospinError('session-replay-gap');
      }
      if (
        command.index === head.index &&
        command.dispositionChainHash !== head.dispositionChainHash
      ) {
        return yield* makeZerospinError('agent-node-checkpoint-conflict');
      }
      if (
        previousHash !== undefined &&
        command.nextHash(previousHash) !== command.dispositionChainHash
      ) {
        return yield* makeZerospinError(
          'projection-disposition-chain-hash-mismatch',
        );
      }
      previousHash = command.dispositionChainHash;
    }

    let predecessorHash = head.dispositionChainHash;
    for (const command of rows) {
      if (command.index <= head.index) continue;
      const failure = yield* applyEvaluatedCommand(
        db,
        agentVersion,
        command,
        predecessorHash,
      ).pipe(wakeRegistry.commitWithRecovery);
      if (failure) {
        console.error('[zerospin] Agent input stopped', failure);
        return yield* makeZerospinError('agent-input-stopped');
      }
      predecessorHash = command.dispositionChainHash;
    }
  });

  // A later owner evaluation decides eligibility. Consume and enqueue the
  // exact occurrence together so retries preserve its original timestamp.
  const enqueueScheduledCommands = Effect.fn(
    'AgentRepo.enqueueScheduledCommands',
  )(function* (agentVersion: number) {
    if (!agent || !materialization || !source) return;
    for (const scheduled of materialization.dueCommands(db, Date.now())) {
      if (!(yield* checkSelectionOrStop())) return;
      yield* makeTx('AgentRepo.enqueueScheduledCommand')(function* (tx) {
        if (getActiveProducerVersion(tx) !== agentVersion) return;
        const command = materialization.consumeScheduledCommand(tx, scheduled);
        if (!command) return;
        yield* storage.enqueue(tx, source, {
          ...command,
          agentVersion: agent.agentVersion,
          payload: JSON.stringify(command.payload),
        });
      })(db).pipe(wakeRegistry.commitWithRecovery);
    }
  });
  /*
   * An enqueue failure must leave previously committed commands deliverable.
   * The alarm reports both failures if delivery also fails.
   *
   * 1. Enqueue due commands for the ready version.
   * 2. Recheck selection before draining the outbox.
   * 3. Propagate any failure to alarm recovery.
   */
  const advance = Effect.fn('AgentRepo.advance')(function* () {
    // 1 — Capture the failure so an earlier command can still be delivered.
    const agentVersion = getActiveProducerVersion();
    if (agentVersion === undefined) return;
    const enqueue = yield* Effect.exit(enqueueScheduledCommands(agentVersion));

    // 2 — A replacement owns a different producer sequence.
    if (getActiveProducerVersion() !== agentVersion) return;
    if (!(yield* checkSelectionOrStop())) return;
    const delivery = yield* Effect.exit(storage.drain(agentVersion));

    // 3 — Preserve the original cause even when delivery succeeds.
    if (Exit.isFailure(enqueue)) {
      return yield* Effect.failCause(
        Exit.isFailure(delivery)
          ? Cause.combine(enqueue.cause, delivery.cause)
          : enqueue.cause,
      );
    }
    if (Exit.isFailure(delivery)) {
      return yield* Effect.failCause(delivery.cause);
    }
  });
  wakeRegistry.register('agent', {
    readNextWakeAt: () => {
      const ready = getActiveProducerVersion() !== undefined;
      const deadline = ready
        ? db
            .select({ dueAt: agentDeadlines.dueAt })
            .from(agentDeadlines)
            .where(eq(agentDeadlines.consumed, false))
            .orderBy(asc(agentDeadlines.dueAt))
            .get()?.dueAt
        : undefined;
      const retry =
        pendingInstallation() || (ready && storage.hasPending())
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
        if (state.status === 'ready') return null;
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
  };
}
