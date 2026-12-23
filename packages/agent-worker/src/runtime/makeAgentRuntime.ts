import type { IAgentRelease } from '@zerospin/core/agent/AgentReleaseSchema';
import { agentScheduleDbConfig } from '@zerospin/core/agent/agentScheduleDbConfig';
import { AgentDeadlineError } from '@zerospin/core/agent/compileCommandSchedules';
import { makeAgentViewMaterialization } from '@zerospin/core/agent/materializeAgentView';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { withSavepoint } from '@zerospin/core/drizzle/withSavepoint';
import { makeZerospinError } from '@zerospin/error';
import { dropAgentMaterializedTables } from '@zerospin/system-worker/agentRepo/agentMaterializedTables';
import { agentRepoDbConfig } from '@zerospin/system-worker/agentRepo/agentRepoDbConfig';
import type {
  IAgentDelivery,
  IExpectedAgentInstallation,
} from '@zerospin/system-worker/agentRepo/agentRuntimeTypes';
import type { IEvaluatedAggregateCommand } from '@zerospin/system-worker/AggregateVersionChain/evaluatedAggregateCommand';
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

/** Project committed resources and enqueue due commands in producer order. */
export function makeAgentRuntime<
  SOURCE extends { agentVersion: number },
  E,
  R,
>(props: {
  db: IDb;
  agentRelease: IAgentRelease | undefined;
  installation: IExpectedAgentInstallation;
  source: SOURCE | undefined;
  storage: IAgentStorage<SOURCE, R>;
  wakeRegistry: IWakeRegistry;
  checkInstallation(
    installation: IExpectedAgentInstallation,
  ): Effect.Effect<void | number, unknown>;
  activateAgentVersion(agentVersion: number): Effect.Effect<void, E, R>;
  readPage(
    cursor: IResourceBranchCursor | null,
  ): Effect.Effect<IResourceBranchPage, E, R>;
  enroll(checkpoint: IResourceBranchCheckpoint): Effect.Effect<void, E, R>;
}) {
  const { checkInstallation, readPage, enroll, activateAgentVersion } = props;

  const {
    db,
    installation: binding,
    agentRelease: agent,
    source,
    storage,
    wakeRegistry,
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
  const getReadyAgentVersion = (connection: Pick<IDb, 'select'> = db) => {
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
      const error = installation.cause.reasons.find(
        reason =>
          Cause.isDieReason(reason) &&
          reason.defect instanceof AgentDeadlineError,
      );
      if (!error || !Cause.isDieReason(error)) {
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
    const installed = yield* tables.initializationState.encodeRow({
      singletonId: 1,
      agentVersion: agent.agentVersion,
      binding: Schema.decodeUnknownSync(Schema.Json)(binding),
      status: 'enrolling',
      error: null,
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

  /* A repeated page may contain a prefix committed before an interruption.
   * 1. Require a ready installation and a nonempty page.
   * 2. Verify continuity inside each command transaction.
   * 3. Advance projected rows and deadlines with the head.
   */
  const receive = Effect.fn('AgentRepo.receive')(function* (input: {
    agentVersion: number | undefined;
    delivery: unknown;
  }) {
    // 1 — Delivery can race the activation reply. Keep it pending until ready.
    const { agentVersion, delivery } = input;
    if (agentVersion === undefined || getReadyAgentVersion() !== agentVersion) {
      return yield* makeZerospinError('agent-node-initialization-required');
    }
    const page = yield* storage.decodePage(delivery);
    // Fanout acknowledges the last row it sent. An empty push cannot prove application.
    if (page.rows.length === 0) {
      return yield* makeZerospinError('session-replay-gap');
    }

    // 2 — Skip repeats but reject a conflicting head or a missing predecessor.
    for (const command of page.rows) {
      yield* makeTx('AgentRepo.applyEvaluatedCommand')(function* (tx) {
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

        // 3 — Advance the projected rows and deadlines with the publication checkpoint.
        if (
          command.nextHash(head.dispositionChainHash) !==
          command.dispositionChainHash
        ) {
          return yield* makeZerospinError(
            'projection-disposition-chain-hash-mismatch',
          );
        }
        yield* materialization.applyEvaluatedCommand({ tx, command });
      })(db).pipe(wakeRegistry.commitWithRecovery);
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
        if (getReadyAgentVersion(tx) !== agentVersion) return;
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
    const agentVersion = getReadyAgentVersion();
    if (agentVersion === undefined) return;
    const enqueue = yield* Effect.exit(enqueueScheduledCommands(agentVersion));

    // 2 — A replacement owns a different producer sequence.
    if (getReadyAgentVersion() !== agentVersion) return;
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
      const ready = getReadyAgentVersion() !== undefined;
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
    getReadyAgentVersion,
  };
}
