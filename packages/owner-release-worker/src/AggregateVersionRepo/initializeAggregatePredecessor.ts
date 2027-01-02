import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { AdapterRefused } from '@zerospin/core/contracts/AdapterRefused';
import type { IDb } from '@zerospin/core/drizzle/types';
import { visibleModels } from '@zerospin/core/models/selectionModels';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import { aggregateVersionRepoDbConfig } from '@zerospin/system-worker/AggregateVersionRepo/aggregateVersionRepoDbConfig';
import { readAggregateMaterializationHead } from '@zerospin/system-worker/AggregateVersionRepo/readAggregateMaterializationHead';
import { getLocalAggregateVersionChain } from '@zerospin/system-worker/ownerOperations/releaseRepoNamespaces';
import { AggregateChains } from '@zerospin/system-worker/repoServices/AggregateChains';
import {
  importBranchPage,
  readBranchImport,
} from '@zerospin/system-worker/resourceBranch/importBranchPage';
import { stageBranchSchedules } from '@zerospin/system-worker/resourceBranch/stageBranchSchedules';
import * as Effect from 'effect/Effect';

import type { replayCommand } from './replayCommands/replayCommand.js';
import { replayCommands } from './replayCommands/replayCommands.js';

/**
 * AggregateVersionRepo initializes a new release before ordinary catch-up.
 * A branch inherits resources, while a rebuild evaluates predecessor commands.
 *
 * 1. Resume a resource branch if declared.
 * 2. Recover publication through the fixed rebuild watermark.
 * 3. Replay and publish bounded predecessor pages.
 */
export const initializeAggregatePredecessor = Effect.fn(
  'AggregateVersionRepo.initializeAggregatePredecessor',
)(
  function* <E, R>(props: {
    db: IDb;
    storage: Pick<DurableObjectStorage, 'sync'>;
    key: Parameters<typeof replayCommand>[0]['key'];
    aggregateRelease: IAnyAggregateRelease;
    execution: Parameters<typeof replayCommand>[0]['execution'];
    commitWithRecovery: Parameters<
      typeof replayCommand
    >[0]['commitWithRecovery'];
    captureActorDiscoveries?: Parameters<
      typeof replayCommand
    >[0]['captureActorDiscoveries'];
    prepareReplayPayload: Parameters<
      typeof replayCommand
    >[0]['prepareReplayPayload'];
    publishThrough(index: number): Effect.Effect<void, E, R>;
  }) {
    const {
      db,
      key,
      storage,
      aggregateRelease,
      execution,
      commitWithRecovery,
      prepareReplayPayload,
      publishThrough,
    } = props;

    // 1 — A durable acknowledgement means the inherited history and the
    // AggregateChain replay cursor already agree.
    const branchProgress =
      aggregateRelease.branchFrom === undefined
        ? undefined
        : readBranchImport(db);
    if (branchProgress?.acknowledged) return;
    const source = yield* (yield* AggregateChains).getRepo({ key });
    if (branchProgress !== undefined) {
      return yield* importAggregateBranch({
        db,
        progress: branchProgress,
        storage,
        key,
        release: aggregateRelease,
        source,
      });
    }

    // 2 — Activation may have committed a page without publishing it. Drain
    // that page even if no new commands remain to evaluate.
    const point = yield* Effect.promise(() =>
      source.prepareAggregatePredecessor({
        aggregateVersion: key.aggregateVersion,
      }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    let afterIndex = readAggregateMaterializationHead(db).aggregateIndex;
    const materializedPrefix = Math.min(afterIndex, point.aggregateIndex);
    if (materializedPrefix > 0) {
      yield* publishThrough(materializedPrefix);
    }
    if (afterIndex >= point.aggregateIndex) return;

    // 3 — The predecessor must first publish through the enrollment point.
    // Later admissions belong to ordinary AggregateChain replay.
    yield* Effect.promise(() =>
      source.catchupAggregatePredecessor({
        aggregateVersion: key.aggregateVersion,
      }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    while (afterIndex < point.aggregateIndex) {
      const { rows } = yield* Effect.promise(() =>
        source.readPredecessorHistoryPage({
          aggregateVersion: key.aggregateVersion,
          afterIndex,
          maxIndex: point.aggregateIndex,
        }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      const last = rows.at(-1);
      if (last === undefined) {
        return yield* makeZerospinError(
          'aggregate-predecessor-history-missing',
        );
      }

      yield* replayCommands({
        source: 'predecessor',
        rows,
        db,
        key,
        execution,
        captureActorDiscoveries: props.captureActorDiscoveries,
        commitWithRecovery,
        prepareReplayPayload,
      });
      yield* publishThrough(last.aggregateIndex);
      afterIndex = last.aggregateIndex;
    }
  },
  Effect.mapError(error =>
    error === AdapterRefused
      ? makeZerospinError('aggregate-predecessor-initialization-refused')
      : error,
  ),
);

/**
 * AggregateVersionRepo keeps the startup gate closed until the imported resources
 * and inherited history share one inclusive checkpoint.
 *
 * 1. Resume the import from durable progress.
 * 2. Install the history boundary.
 * 3. Acknowledge the inherited prefix.
 */
const importAggregateBranch = Effect.fn(
  'AggregateVersionRepo.importAggregateBranch',
)(function* (props: {
  db: IDb;
  storage: Pick<DurableObjectStorage, 'sync'>;
  key: Parameters<typeof replayCommand>[0]['key'];
  release: IAnyAggregateRelease;
  progress: ReturnType<typeof readBranchImport>;
  source: Effect.Success<ReturnType<AggregateChains['Service']['getRepo']>>;
}) {
  const { db, storage, key, release, source } = props;
  const { materializationHead } = aggregateVersionRepoDbConfig.schema;
  let { progress } = props;

  // 1 — Each page commits its cursor with staged rows. Sync before the next
  // request so interrupted startup can resume from that exact cursor.
  while (progress.checkpoint === null) {
    const { cursor } = progress;
    const page = yield* Effect.promise(() =>
      source.readAggregateBranchPage({
        aggregateVersion: key.aggregateVersion,
        cursor,
      }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    const staged = yield* stageBranchSchedules({
      db,
      terminal: page,
      ...(release.scheduledContracts
        ? { contracts: release.scheduledContracts }
        : {}),
      read: schedule =>
        Effect.promise(() =>
          source.readAggregateBranchPage({
            aggregateVersion: key.aggregateVersion,
            cursor,
            schedule,
          }),
        ).pipe(Effect.flatMap(readRpcEnvelope)),
    }).pipe(
      Effect.as(true),
      Effect.catch(error =>
        error.code === 'branch-schedule-checkpoint-changed'
          ? Effect.succeed(false)
          : Effect.fail(error),
      ),
    );
    if (!staged) continue;
    importBranchPage(
      db,
      visibleModels(release),
      cursor,
      page,
      materializationHead.aggregateIndex,
    );
    yield* Effect.promise(() => storage.sync());
    progress = readBranchImport(db);
  }

  const checkpoint = progress.checkpoint;

  // 2 — The last resource page fixes the index and hash. AggregateVersionChain
  // checks both against published predecessor history.
  const history = yield* getLocalAggregateVersionChain({ key });
  yield* Effect.promise(() => history.initializeBranchHistory(checkpoint)).pipe(
    Effect.flatMap(readRpcEnvelope),
  );

  // 3 — Only now may AggregateChain release its compaction floor. A lost reply
  // repeats this acknowledgement without importing resources again.
  yield* Effect.promise(() =>
    source.acknowledgeAggregateBranch({
      aggregateVersion: key.aggregateVersion,
      caughtUpThrough: checkpoint.caughtUpThrough,
    }),
  ).pipe(Effect.flatMap(readRpcEnvelope));
  db.update(aggregateVersionRepoDbConfig.schema.branchImport)
    .set({ acknowledged: true })
    .run();
});
