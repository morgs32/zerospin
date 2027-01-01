import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { resolveAggregateActorVersion } from '@zerospin/core/aggregateActor/getAggregateActorVersion';
import type { IAggregateResourceRange } from '@zerospin/core/aggregateSession/AggregateResourceChangesSchema';
import type { IActorDelta } from '@zerospin/core/aggregateSession/types';
import { applyDeferredOperationTx } from '@zerospin/core/contracts/applyOperationTx';
import type { IEvaluatedAggregateCommand } from '@zerospin/core/contracts/evaluatedAggregateCommand';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import { makeSelectedResourceDelta } from '@zerospin/core/models/reads/makeSelectedResourceDelta';
import { makeZerospinError } from '@zerospin/error';
import { eq, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { aggregateCommandResolution } from '../../actorVersionHistory/commandResolution.js';
import { encodePendingResolution } from '../../actorVersionHistory/resolutionStorage.js';
import type { IAggregateActorVersionKey } from '../../AggregateActorExposedArchive/aggregateActorArchive.js';
import {
  advanceDispositionChainHash,
  genesisDispositionChainHash,
} from '../../aggregateDispositionChainHash/aggregateDispositionChainHash.js';
import { runEvaluatedCommandHook } from '../../projection/runEvaluatedCommandHook.js';
import { aggregateProjectionDbConfig } from '../aggregateProjectionDbConfig.js';
import { recordSelectionChanges } from '../recordSelectionChanges.js';
import { resolveAggregateProjectionView } from '../resolveAggregateProjectionView.js';

import { prepareEvaluatedCommandForReplay } from './prepareEvaluatedCommandForReplay.js';

/*
 * An Aggregate Actor projection applies the owner’s recorded model
 * operations. Each page commits selected publications, resources and the
 * checkpoint together.
 *
 * 1. Check capacity for fresh positions.
 * 2. Capture the selected view before the page.
 * 3. Validate each command and apply its ordered model changes.
 * 4. Freeze the delta and private progress before advancing the head.
 */
export const applyEvaluatedCommandsTx = makeTx(
  'AggregateProjection.applyEvaluatedCommandsTx',
)(function* (
  tx: ITx,
  props: {
    rows: readonly IEvaluatedAggregateCommand[];
    publishLegacy?: boolean;
    aggregateRelease: IAnyAggregateRelease;
    key: IAggregateActorVersionKey;
  },
) {
  const { rows, aggregateRelease, key, publishLegacy = true } = props;
  const actor = yield* resolveAggregateActorVersion(
    { [aggregateRelease.version]: aggregateRelease },
    key,
  );
  const readResources = yield* resolveAggregateProjectionView({
    key,
    aggregateRelease,
  });
  tx.run(sql.raw('PRAGMA defer_foreign_keys = ON;'));
  const { schema, tables } = aggregateProjectionDbConfig;
  const head = tx
    .select()
    .from(schema.materializationHead)
    .where(eq(schema.materializationHead.singletonId, 1))
    .get();
  const from = {
    aggregateIndex: head?.aggregateIndex ?? 0,
    dispositionChainHash:
      head?.dispositionChainHash ?? genesisDispositionChainHash(),
  };
  let through = from;

  // 1 — Retried positions consume no space. A fresh refusal still needs a row.
  const freshCount = new Set(
    rows
      .filter(row => row.aggregateIndex > from.aggregateIndex)
      .map(row => row.aggregateIndex),
  ).size;
  if (freshCount > 64) {
    return yield* makeZerospinError('projection-publication-batch-too-large');
  }
  const pendingCount = !publishLegacy
    ? 0
    : (tx
        .select({ count: sql<number>`COUNT(*)` })
        .from(schema.exposedCommandOutbox)
        .get()?.count ?? 0);
  if (pendingCount + freshCount > 64) {
    return yield* makeZerospinError('projection-publication-backlog-full');
  }

  // 2 — A relation can change visibility even for a row the command never touched.
  let selectionDenied = head?.selectionDenied ?? false;
  const before = selectionDenied ? [] : yield* readResources(tx);
  let after = before;
  const empty: IActorDelta = { upserted: [], deleted: [] };
  let batchDelta: IActorDelta | undefined = empty;

  // 3 — Validate before skipping duplicates. Repeating outgoing operations here
  // would dispatch work already owned by the original execution.
  for (const input of rows) {
    const { evaluatedCommand, modelOperations } =
      yield* prepareEvaluatedCommandForReplay({ input, aggregateRelease, key });
    const { aggregateIndex, id, commandName, outcome } = evaluatedCommand;
    // AggregateVersionChain has already fixed command identity at repeated positions.
    if (aggregateIndex <= through.aggregateIndex) {
      if (
        aggregateIndex === through.aggregateIndex &&
        evaluatedCommand.dispositionChainHash !== through.dispositionChainHash
      ) {
        return yield* makeZerospinError(
          'projection-disposition-chain-hash-mismatch',
        );
      }
      continue;
    }
    if (aggregateIndex !== through.aggregateIndex + 1) {
      return yield* makeZerospinError('projection-result-index-gap');
    }

    const nextDispositionChainHash = advanceDispositionChainHash({
      previousDispositionChainHash: through.dispositionChainHash,
      aggregateIndex,
      commandId: id,
      outcome,
    });
    if (nextDispositionChainHash !== evaluatedCommand.dispositionChainHash) {
      return yield* makeZerospinError(
        'projection-disposition-chain-hash-mismatch',
      );
    }
    for (const { operation, appliedAt } of modelOperations) {
      yield* applyDeferredOperationTx({ tx, operation, appliedAt });
    }

    const observation = yield* runEvaluatedCommandHook({
      tx,
      release: aggregateRelease,
      actor,
      command: evaluatedCommand,
      aggregateId: key.aggregateId,
      identity: key.identity,
    });

    through = {
      aggregateIndex,
      dispositionChainHash: nextDispositionChainHash,
    };

    // A denied position publishes no resources. Regrant compares with the
    // empty graph even when the denial was committed in a previous page.
    const wasDenied = selectionDenied;
    selectionDenied = observation._tag === 'ActorAccessDenied';
    if (!publishLegacy) continue;

    let delta = empty;
    if (
      wasDenied !== selectionDenied ||
      (observation._tag === 'Authorized' &&
        (modelOperations.length > 0 || observation.changed))
    ) {
      const previous = after;
      after = selectionDenied ? [] : yield* readResources(tx);
      delta = makeSelectedResourceDelta({ before: previous, after });
      // A single mutating command already compared both batch boundaries.
      batchDelta = previous === before ? delta : undefined;
    }
    const row = yield* tables.exposedCommandOutbox
      .encodeRow({
        ...through,
        id,
        commandName,
        delta,
        ...encodePendingResolution(
          aggregateCommandResolution({
            key,
            command: evaluatedCommand,
          }),
        ),
      })
      .pipe(Effect.orDie);
    tx.insert(schema.exposedCommandOutbox).values(row).run();
  }

  // 4 — A retry has no new range. An empty net delta still advances the head.
  if (through === from) return null;
  const delta = publishLegacy
    ? (batchDelta ?? makeSelectedResourceDelta({ before, after }))
    : makeSelectedResourceDelta({
        before,
        after: selectionDenied ? [] : yield* readResources(tx),
      });
  recordSelectionChanges(tx, through.aggregateIndex, delta);
  tx.insert(schema.materializationHead)
    .values({ singletonId: 1, ...through, selectionDenied })
    .onConflictDoUpdate({
      target: schema.materializationHead.singletonId,
      set: { ...through, selectionDenied },
    })
    .run();
  return { from, through, delta } satisfies IAggregateResourceRange;
});
