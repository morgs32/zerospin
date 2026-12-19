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
import { makeZerospinError } from '@zerospin/error';
import { dropAgentMaterializedTables } from '@zerospin/system-worker/agentNodeRepo/agentMaterializedTables';
import { agentNodeRepoDbConfig } from '@zerospin/system-worker/agentNodeRepo/agentNodeRepoDbConfig';
import type {
  IAgentNodeDelivery,
  IAgentNodeExposedCommand,
  IExpectedAgentInstallation,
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
  subscribe(currentIndex: number): Effect.Effect<void, E, R>;
}) {
  const captureSnapshot = props.captureSnapshot.bind(props);
  const checkInstallation = props.checkInstallation.bind(props);
  const subscribe = props.subscribe.bind(props);
  const activateAgentVersion = props.activateAgentVersion.bind(props);
  const {
    db,
    aggregateId,
    installation: binding,
    agentRelease: agent,
    ownerRelease,
    source,
    storage,
    wakeRegistry,
  } = props;
  const materialization =
    agent === undefined || ownerRelease === undefined
      ? undefined
      : makeAgentViewMaterialization(agent, ownerRelease.contracts);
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
   * The Node address survives an Agent upgrade. SystemRepo retires admission
   * separately, so this transaction replaces only local state.
   *
   * 1. Resolve the requested installation or removal.
   * 2. Resume a matching version and reject stale requests.
   * 3. Discard the previous view and producer data together.
   */
  const beginInstallation = makeTx('AgentNodeRepo.beginInstallation')(
    function* (tx: ITx, removedAgentVersion?: number) {

      // 1 — A removal needs its version even when no executable remains.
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

      // 2 — An unchanged deployment keeps pending wakes and frozen deliveries.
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

      // 3 — A successor starts a fresh push sequence. No old prediction can follow it.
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
      const removed = yield* checkInstallation(binding);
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
      yield* activateAgentVersion(agentVersion);
    },
  );
  const pendingInstallation = () => {
    const state = readState();
    return state?.status === 'initializing' && isCurrent(state);
  };
  /*
   * Install the Agent projection as the Node's confirmed starting view.
   * A bad authored deadline pauses this installation until an explicit retry.
   *
   * 1. Capture a snapshot from the bound Agent release.
   * 2. Recheck the installation and derive initial wakes.
   * 3. Commit a paused failure or a resumable checkpoint.
   */
  const installSnapshot = Effect.fn('AgentNodeRepo.installSnapshot')(function* (
    agentVersion: number,
  ) {
    if (!materialization) {
      return yield* makeZerospinError('agent-owner-unavailable');
    }

    // 1 — Publication and hash verification belong to the projection Repo.
    const snapshot = yield* captureSnapshot();
    if (!matches(snapshot.source)) {
      return yield* makeZerospinError('agent-node-source-version-mismatch');
    }

    // 2 — The binding must still match when the remote snapshot returns.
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

      // 3 — The savepoint rolls back partial tables and wakes before recording the error.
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
  /*
   * Both initialization and alarm recovery resume here. Only the root
   * Chain can switch the producer allowed to submit Agent commands.
   *
   * 1. Reuse or install the selected checkpoint.
   * 2. Subscribe before requesting activation.
   * 3. Mark the Node ready after the Chain replies.
   */
  const finishInstallation = Effect.fn('AgentNodeRepo.finishInstallation')(
    function* () {

      // 1 — A matching head proves even an empty snapshot committed its schedule.
      if (!pendingInstallation()) return;
      if (!source) return yield* makeZerospinError('agent-owner-unavailable');
      let head = storage.readHead();
      if (!head) {
        yield* installSnapshot(source.agentVersion);
        if (!pendingInstallation()) return;
        head = storage.readHead();
      }
      if (!head || !matches(head.source)) {
        return yield* makeZerospinError('agent-node-checkpoint-conflict');
      }

      // 2 — Catch changes published during installation. Early delivery retries.
      yield* subscribe(head.index);

      // 3 — Recheck selection before activation. Both RPCs can repeat after a lost reply.
      yield* activateProducer(source.agentVersion);
      db.update(schema.initializationState).set({ status: 'ready' }).run();
    },
  );
  /*
   * The Agent VersionChain advances its delivery cursor only when this page
   * returns. A retry may repeat a prefix committed before an interruption.
   *
   * 1. Require a ready installation and a nonempty page.
   * 2. Verify continuity inside each command transaction.
   * 3. Advance the view, schedule and prediction state with the head.
   */
  const receive = Effect.fn('AgentNodeRepo.receive')(function* (input: {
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

        // 3 — Selected history retires predictions. Admission clears the outbox.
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
  /*
   * The Node runs its committed schedule while selected history can still be
   * in transit. The owner contract must check the occurrence at execution.
   *
   * 1. Find due occurrences and recheck the selected installation.
   * 2. Load prior predictions in producer order.
   * 3. Consume one occurrence with its staged commands.
   */
  const runDueWakes = Effect.fn('AgentNodeRepo.runDueWakes')(function* (
    agentVersion: number,
  ) {
    if (!agent || !materialization || !ownerRelease || !source) return;

    // 1 — Replacement can stop this pass between occurrences.
    for (const scheduled of materialization.dueWakes(db, Date.now())) {
      if (!(yield* checkSelectionOrStop())) return;
      yield* makeTx('AgentNodeRepo.consumeWake')(function* (tx) {
        if (getReadyAgentVersion(tx) !== agentVersion) return;

        // 2 — The callback must see earlier stages even while delivery is pending.
        const pending = tx
          .select()
          .from(schema.pendingAgentCommands)
          .orderBy(asc(schema.pendingAgentCommands.pushIndex))
          .all();

        // 3 — A changed deadline makes the occurrence stale. Otherwise each new
        // prediction and frozen delivery share one push index in this transaction.
        yield* materialization.consumeWake(tx, scheduled, {
          aggregateId,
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
  });
  /*
   * A failed wake must leave previously committed commands deliverable.
   * The alarm reports both failures if delivery also fails.
   *
   * 1. Attempt due wakes for the ready version.
   * 2. Recheck selection before draining the outbox.
   * 3. Propagate any failure to alarm recovery.
   */
  const advance = Effect.fn('AgentNodeRepo.advance')(function* () {

    // 1 — Capture the failure so an earlier successful wake can still make progress.
    const agentVersion = getReadyAgentVersion();
    if (agentVersion === undefined) return;
    const wakes = yield* Effect.exit(runDueWakes(agentVersion));

    // 2 — A replacement owns a different producer sequence.
    if (getReadyAgentVersion() !== agentVersion) return;
    if (!(yield* checkSelectionOrStop())) return;
    const delivery = yield* Effect.exit(storage.drain(agentVersion));

    // 3 — Preserve the original cause even when delivery succeeds.
    if (Exit.isFailure(wakes)) {
      return yield* Effect.failCause(
        Exit.isFailure(delivery)
          ? Cause.combine(wakes.cause, delivery.cause)
          : wakes.cause,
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
            .select({ at: schema.pendingAgentWakes.at })
            .from(schema.pendingAgentWakes)
            .orderBy(asc(schema.pendingAgentWakes.at))
            .get()?.at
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
  };
}
