import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { DownAdapterRefused } from '@zerospin/core/contracts/DownAdapterRefused';
import type { IDb } from '@zerospin/core/drizzle/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import { genesisDispositionChainHash } from '@zerospin/system-worker/aggregateDispositionChainHash/aggregateDispositionChainHash';
import { aggregateVersionRepoDbConfig } from '@zerospin/system-worker/AggregateVersionRepo/aggregateVersionRepoDbConfig';
import { readAggregateMaterializationHead } from '@zerospin/system-worker/AggregateVersionRepo/readAggregateMaterializationHead';
import { AggregateChains } from '@zerospin/system-worker/repoServices/AggregateChains';
import { AggregateVersionChains } from '@zerospin/system-worker/repoServices/AggregateVersionChains';
import {
  importBranchPage,
  readBranchImport,
} from '@zerospin/system-worker/resourceBranch/importBranchPage';
import * as Effect from 'effect/Effect';

import type { replayCommand } from './replayCommands/replayCommand.js';
import { replayCommands } from './replayCommands/replayCommands.js';

/** Initialize through the fixed predecessor prefix before opening the Repo. */
export const initializeAggregatePredecessor = Effect.fn(
  'AggregateVersionRepo.initializeAggregatePredecessor',
)(
  function* <E, R>(props: {
    db: IDb;
    storage: Pick<DurableObjectStorage, 'sync'>;
    key: Parameters<typeof replayCommand>[0]['key'];
    aggregateRelease: IAnyAggregateRelease;
    execution: Parameters<typeof replayCommand>[0]['execution'];
    prepareReplayPayload: Parameters<
      typeof replayCommand
    >[0]['prepareReplayPayload'];
    publishThrough(index: number): Effect.Effect<void, E, R>;
  }) {
    const {
      db,
      key,
      aggregateRelease,
      execution,
      prepareReplayPayload,
      publishThrough,
    } = props;
    const branchProgress =
      aggregateRelease.branchFrom === undefined
        ? undefined
        : readBranchImport(db);
    if (branchProgress?.acknowledged) return;
    const source = yield* (yield* AggregateChains).getRepo({ key });
    const point = yield* Effect.promise(() =>
      source.prepareAggregatePredecessor({
        aggregateVersion: key.aggregateVersion,
      }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    if (branchProgress !== undefined) {
      return yield* importAggregateBranch({
        db,
        progress: branchProgress,
        storage: props.storage,
        key,
        release: aggregateRelease,
        aggregateIndex: point.aggregateIndex,
        source,
      });
    }
    let afterIndex = readAggregateMaterializationHead(db).aggregateIndex;
    // An interrupted activation can leave a materialized but unpublished prefix.
    const materializedPrefix = Math.min(afterIndex, point.aggregateIndex);
    if (materializedPrefix > 0) {
      yield* publishThrough(materializedPrefix);
    }
    if (afterIndex >= point.aggregateIndex) return;

    yield* Effect.promise(() =>
      source.catchupAggregatePredecessor({
        aggregateVersion: key.aggregateVersion,
      }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    const history = yield* (yield* AggregateVersionChains).getRepo({
      key: { ...key, aggregateVersion: point.aggregateVersion },
    });
    while (afterIndex < point.aggregateIndex) {
      const { rows } = yield* Effect.promise(() =>
        history.getEvaluatedCommandPage({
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
        prepareReplayPayload,
      });
      yield* publishThrough(last.aggregateIndex);
      afterIndex = last.aggregateIndex;
    }
  },
  Effect.mapError(error =>
    error === DownAdapterRefused
      ? makeZerospinError('aggregate-predecessor-initialization-refused')
      : error,
  ),
);

/** Resume resource paging, then publish the inherited history checkpoint before enrolling the suffix. */
const importAggregateBranch = Effect.fn(
  'AggregateVersionRepo.importAggregateBranch',
)(function* (props: {
  db: IDb;
  storage: Pick<DurableObjectStorage, 'sync'>;
  key: Parameters<typeof replayCommand>[0]['key'];
  release: IAnyAggregateRelease;
  progress: ReturnType<typeof readBranchImport>;
  aggregateIndex: number;
  source: Effect.Success<ReturnType<AggregateChains['Service']['getRepo']>>;
}) {
  const { db, storage, key, release, aggregateIndex, source } = props;
  const { branchImport, materializationHead } =
    aggregateVersionRepoDbConfig.schema;
  let { progress } = props;
  if (progress.checkpoint === null && aggregateIndex > 0) {
    yield* Effect.promise(() =>
      source.catchupAggregatePredecessor({
        aggregateVersion: key.aggregateVersion,
      }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
  }
  while (progress.checkpoint === null) {
    const { cursor } = progress;
    // The command-derived view before command 1 is always empty.
    const page =
      aggregateIndex === 0
        ? {
            rows: [],
            checkpoint: {
              caughtUpThrough: 0,
              dispositionChainHash: genesisDispositionChainHash(),
            },
          }
        : yield* Effect.promise(() =>
            source.readAggregateBranchPage({
              aggregateVersion: key.aggregateVersion,
              cursor,
            }),
          ).pipe(Effect.flatMap(readRpcEnvelope));
    if (
      page.checkpoint !== null &&
      page.checkpoint.caughtUpThrough !== aggregateIndex
    ) {
      return yield* makeZerospinError('aggregate-branch-checkpoint-mismatch');
    }
    importBranchPage(
      db,
      release.models,
      cursor,
      page,
      materializationHead.aggregateIndex,
    );
    yield* Effect.promise(() => storage.sync());
    progress = readBranchImport(db);
  }

  const checkpoint = progress.checkpoint;
  const history = yield* (yield* AggregateVersionChains).getRepo({ key });
  yield* Effect.promise(() => history.initializeBranchHistory(checkpoint)).pipe(
    Effect.flatMap(readRpcEnvelope),
  );
  yield* Effect.promise(() =>
    source.acknowledgeAggregateBranch({
      aggregateVersion: key.aggregateVersion,
      caughtUpThrough: checkpoint.caughtUpThrough,
    }),
  ).pipe(Effect.flatMap(readRpcEnvelope));
  db.update(branchImport).set({ acknowledged: true }).run();
});
