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
  type IAgentAdmissionFailure,
  type IAgentInputFailure,
} from '@zerospin/system-worker/agentRepo/agentRepoDbConfig';
import type {
  IAgentDelivery,
  IAgentInitializationRequest,
  IExpectedAgentInstallation,
} from '@zerospin/system-worker/agentRepo/agentRuntimeTypes';
import type { aggregateAgentRepoDbConfig } from '@zerospin/system-worker/AggregateAgentRepo/aggregateAgentRepoDbConfig';
import type { IEvaluatedAggregateCommand } from '@zerospin/system-worker/AggregateVersionChain/evaluatedAggregateCommand';
import type { IRecoveryRegistry } from '@zerospin/system-worker/makeRecoveryRegistry/makeRecoveryRegistry';
import type { IWakeRegistry } from '@zerospin/system-worker/makeWakeRegistry/makeWakeRegistry';
import type {
  IResourceBranchCheckpoint,
  IResourceBranchCursor,
  IResourceBranchPage,
} from '@zerospin/system-worker/resourceBranch/resourceBranch';
import type { serviceAgentRepoDbConfig } from '@zerospin/system-worker/ServiceAgentRepo/serviceAgentRepoDbConfig';
import type { IEvaluatedServiceCommand } from '@zerospin/system-worker/ServiceVersionChain/evaluatedServiceCommand';
import { and, asc, eq, lte } from 'drizzle-orm';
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
import type { IAgentAdmission } from './readAgentAdmission.js';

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
export type IAgentStorage<SOURCE, DELIVERY> = {
  readHead(connection?: Pick<IDb, 'select'>): IAgentHead<SOURCE> | undefined;
  outbox:
    | typeof aggregateAgentRepoDbConfig.schema.commandDeliveryOutbox
    | typeof serviceAgentRepoDbConfig.schema.commandDeliveryOutbox;
  decodeDelivery(row: unknown): Effect.Effect<DELIVERY, unknown>;
  discardInstallation(tx: ITx): void;
  enqueue(props: {
    tx: ITx;
    source: SOURCE;
    input: Pick<
      IAgentDelivery,
      'commandName' | 'contractVersion' | 'payload' | 'agentVersion'
    >;
  }): Effect.Effect<void, unknown>;
  decodePage(
    input: unknown,
  ): Effect.Effect<
    { rows: readonly IAgentEvaluation[]; lastIndex: number },
    unknown
  >;
};
const { schema, tables } = agentRepoDbConfig;
const { agentDeadlines } = agentScheduleDbConfig.schema;

export type IAgentRuntimeProps<E, R, DELIVERY> = {
  db: IDb;
  awaitStartup(): Promise<unknown>;
  installation: IExpectedAgentInstallation;
  wakeRegistry: IWakeRegistry;
  recoveryRegistry: IRecoveryRegistry;
  start(operation: Effect.Effect<void, unknown, R>): void;
  checkInstallation(
    installation: IExpectedAgentInstallation,
  ): Effect.Effect<void | number, unknown>;
  admit(delivery: DELIVERY): Effect.Effect<IAgentAdmission, E, R>;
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

// Error.message is non-enumerable. Persist only these fields, never the authored cause.
function deadlineDetails(error: AgentDeadlineError) {
  const { commandName, resourceId, message } = error;
  return { commandName, resourceId, message };
}

/** Project committed resources and enqueue due commands in producer order. */
export function makeAgentRuntime<
  SOURCE extends { agentVersion: number },
  E,
  R,
  DELIVERY extends IAgentDelivery,
>(
  props: IAgentRuntimeProps<E, R, DELIVERY> & {
    agentRelease: IAgentRelease | undefined;
    source: SOURCE | undefined;
    storage: IAgentStorage<SOURCE, DELIVERY>;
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
    start,
    admit,
    retireSubscription,
    inputFailure,
  } = props;
  const { outbox } = storage;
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
    return state?.status === 'ready' &&
      state.admissionFailure === null &&
      isCurrent(state)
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
    request: IAgentInitializationRequest,
  ) {
    const { importAttempt = 0, removedAgentVersion } = request;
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
        // Consume the request with the transition to importing. A lost
        // failure reply can then be retried without running dueAt again.
        if (
          (state.status === 'initializationFailed' ||
            state.status === 'initializing') &&
          importAttempt > state.importAttempt
        ) {
          return tx
            .update(schema.initializationState)
            .set({
              status: 'initializing',
              error: null,
              inputFailure: null,
              importAttempt,
            })
            .returning()
            .get();
        }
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
      importAttempt,
      binding: Schema.decodeUnknownSync(Schema.Json)(nextBinding),
      status: nextBinding === null ? 'stopped' : 'initializing',
      error: null,
      inputFailure: null,
      admissionFailure: null,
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
      yield* beginInstallation(db, { removedAgentVersion: removed });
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
    const state = readState(tx);
    if (
      !agent ||
      !materialization ||
      !importer ||
      state?.status !== 'initializing' ||
      !isCurrent(state) ||
      !isEqual(readImportCursor(tx), cursor)
    ) {
      return yield* makeZerospinError('agent-node-checkpoint-conflict');
    }
    const checkpoint = yield* importer.stagePage({ tx, cursor, input: page });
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
      const failure = inputFailure(
        checkpoint.caughtUpThrough,
        deadlineDetails(error),
      );
      const failed = yield* tables.initializationState.encodeRow({
        ...(yield* tables.initializationState.decodeRow(state)),
        status: 'initializationFailed',
        error: String(error),
        inputFailure: failure,
      });
      tx.update(schema.initializationState).set(failed).run();
      return failure;
    }
    const installed = yield* tables.initializationState.encodeRow({
      ...(yield* tables.initializationState.decodeRow(state)),
      status: 'enrolling',
      materializedTables: materialization.definitions,
    });
    tx.update(schema.initializationState).set(installed).run();
    return;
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
        const failure = yield* importPage(db, cursor, page).pipe(
          wakeRegistry.commitWithRecovery,
        );
        if (failure) {
          console.error('[zerospin] Agent import failed', failure);
          return;
        }
      }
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
      if (state.inputFailure !== null || state.admissionFailure !== null) {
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
      const failure = inputFailure(command.index, deadlineDetails(error));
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
    const { rows, lastIndex } = yield* storage.decodePage(delivery);
    yield* Effect.promise(props.awaitStartup);
    const state = readState();
    if (
      state?.status !== 'ready' ||
      state.agentVersion !== agentVersion ||
      !isCurrent(state)
    ) {
      return yield* makeZerospinError('agent-node-initialization-required');
    }
    if (state.inputFailure !== null || state.admissionFailure !== null) {
      return yield* makeZerospinError('agent-input-stopped');
    }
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
  )(function* () {
    const agentVersion = getActiveProducerVersion();
    if (agentVersion === undefined || !materialization || !source) return;
    for (const scheduled of materialization.dueCommands(db, Date.now())) {
      if (!(yield* checkSelectionOrStop())) return;
      yield* makeTx('AgentRepo.enqueueScheduledCommand')(function* (tx) {
        if (getActiveProducerVersion(tx) !== agentVersion) return;
        const command = materialization.consumeScheduledCommand(tx, scheduled);
        if (!command) return;
        yield* storage.enqueue({
          tx,
          source,
          input: {
            ...command,
            agentVersion,
            payload: JSON.stringify(command.payload),
          },
        });
      })(db).pipe(wakeRegistry.commitWithRecovery);
    }
  });

  // A rejected position cannot be skipped. Preserve both failures if an
  // earlier deadline error has already stopped input and retired the cursor.
  const stopAdmission = makeTx('AgentRepo.stopAdmission')(function* (
    tx,
    failure: IAgentAdmissionFailure,
  ) {
    if (getActiveProducerVersion(tx) !== failure.agentVersion) return false;
    const state = yield* tables.initializationState.decodeRow(readState(tx));
    const stopped = yield* tables.initializationState.encodeRow({
      ...state,
      admissionFailure: failure,
      retirementPending: state.inputFailure === null || state.retirementPending,
    });
    tx.update(schema.initializationState).set(stopped).run();
    return true;
  });

  const nextDelivery = (agentVersion: number) =>
    db
      .select()
      .from(outbox)
      .where(eq(outbox.agentVersion, agentVersion))
      .orderBy(asc(outbox.pushIndex))
      .get();

  // Admission runs outside the enqueue transaction. Only the Chain's reply
  // for this installation can retire a prefix of its frozen deliveries.
  const drain = Effect.fn('AgentRepo.drain')(function* (props: {
    agentVersion: number;
  }) {
    const { agentVersion } = props;
    for (;;) {
      // A later wake may commit new positions while admission is in flight.
      const through =
        db.select().from(schema.producerPosition).get()?.lastPushIndex ?? 0;
      const row = nextDelivery(agentVersion);
      if (!row || row.pushIndex > through) return;
      if (
        !(yield* checkSelectionOrStop()) ||
        getActiveProducerVersion() !== agentVersion
      ) {
        return;
      }
      const delivery = yield* storage.decodeDelivery(row);
      const reply = yield* admit(delivery);
      if (!(yield* checkSelectionOrStop())) return;
      if (!('acknowledgedPushIndex' in reply)) {
        const stopped = yield* stopAdmission(db, reply).pipe(
          recoveryRegistry.commitWithRecovery,
        );
        if (stopped) console.error('[zerospin] Agent admission stopped', reply);
        return;
      }
      if (getActiveProducerVersion() !== agentVersion) return;
      db.delete(outbox)
        .where(
          and(
            eq(outbox.agentVersion, agentVersion),
            lte(
              outbox.pushIndex,
              Math.min(reply.acknowledgedPushIndex, through),
            ),
          ),
        )
        .run();
    }
  });

  // Alarm recovery and a fresh enqueue share one attempt. The live claim
  // and cooldown are local. After eviction the frozen head alone permits retry.
  const pendingVersion = () => {
    const agentVersion = getActiveProducerVersion();
    return agentVersion !== undefined && nextDelivery(agentVersion)
      ? agentVersion
      : undefined;
  };
  let retryAt = 0;
  const startDelivery = () => {
    if (Date.now() < retryAt) return;
    const agentVersion = pendingVersion();
    if (agentVersion === undefined) return;
    retryAt = Infinity;
    start(
      drain({ agentVersion }).pipe(
        Effect.onExit(exit =>
          Effect.sync(() => {
            retryAt = Exit.isFailure(exit) ? Date.now() + 1000 : 0;
          }),
        ),
      ),
    );
  };
  recoveryRegistry.registerDrain(
    'deliverAgentCommands',
    () => pendingVersion() !== undefined,
    startDelivery,
  );

  wakeRegistry.register('agent', {
    readNextWakeAt: () => {
      if (pendingInstallation()) return Date.now() + 1000;
      if (getActiveProducerVersion() === undefined) return null;
      return (
        db
          .select({ dueAt: agentDeadlines.dueAt })
          .from(agentDeadlines)
          .where(eq(agentDeadlines.consumed, false))
          .orderBy(asc(agentDeadlines.dueAt))
          .get()?.dueAt ?? null
      );
    },
    run: Effect.gen(function* () {
      if (!(yield* checkSelectionOrStop())) return;
      yield* finishInstallation();
      // Recovery sampled the outbox before this wake. Offer newly frozen
      // commands immediately, without keeping the wake open for a Chain RPC.
      yield* enqueueScheduledCommands().pipe(
        Effect.ensuring(Effect.sync(startDelivery)),
      );
    }).pipe(advanceGate.withPermits(1)),
  });
  return {
    initialize: (request: IAgentInitializationRequest = {}) =>
      Effect.gen(function* () {
        const { expectedBinding, removedAgentVersion } = request;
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
        const state = yield* beginInstallation(db, request).pipe(
          wakeRegistry.commitWithRecovery,
        );
        if (!state || state.status === 'stopped') return null;
        if (state.status === 'ready') return null;
        if (state.status === 'initializationFailed') return state.error;
        yield* finishInstallation();
        return readState()?.error ?? null;
      }).pipe(
        advanceGate.withPermits(1),
        // A stopped installation leaves no deadline to protect. Recompute
        // under the scheduling permit so a successor keeps its own wake.
        Effect.onExit(exit =>
          wakeRegistry
            .reconcile({
              preserveEarlier:
                Exit.isFailure(exit) ||
                request.removedAgentVersion === undefined,
            })
            .pipe(Effect.orDie),
        ),
      ),
    receive,
  };
}
