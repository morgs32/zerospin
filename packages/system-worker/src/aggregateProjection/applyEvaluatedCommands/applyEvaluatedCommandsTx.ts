import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { resolveAggregateActorVersion } from '@zerospin/core/aggregateActor/getAggregateActorVersion';
import type { IAggregateResourceRange } from '@zerospin/core/aggregateSession/AggregateResourceChangesSchema';
import { applyDeferredOperationTx } from '@zerospin/core/contracts/applyOperationTx';
import type { IEvaluatedAggregateCommand } from '@zerospin/core/contracts/evaluatedAggregateCommand';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import { makeSelectedResourceDelta } from '@zerospin/core/models/reads/makeSelectedResourceDelta';
import { makeZerospinError } from '@zerospin/error';
import { eq, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import type { IAggregateActorVersionKey } from '../../AggregateActorVersionRepo/aggregateActorVersionRepoName.js';
import {
  advanceDispositionChainHash,
  genesisDispositionChainHash,
} from '../../aggregateDispositionChainHash/aggregateDispositionChainHash.js';
import { runEvaluatedCommandHook } from '../../projection/runEvaluatedCommandHook.js';
import { aggregateProjectionDbConfig } from '../aggregateProjectionDbConfig.js';
import { recordSelectionChanges } from '../recordSelectionChanges.js';
import { resolveAggregateProjectionView } from '../resolveAggregateProjectionView.js';

import { prepareEvaluatedCommandForReplay } from './prepareEvaluatedCommandForReplay.js';

/** Replay the ordered page and commit its net selection with the checkpoint. */
export const applyEvaluatedCommandsTx = makeTx(
  'AggregateProjection.applyEvaluatedCommandsTx',
)(function* (
  tx: ITx,
  props: {
    rows: readonly IEvaluatedAggregateCommand[];
    aggregateRelease: IAnyAggregateRelease;
    key: IAggregateActorVersionKey;
  },
) {
  const { rows, aggregateRelease, key } = props;
  const actor = yield* resolveAggregateActorVersion(
    { [aggregateRelease.version]: aggregateRelease },
    key,
  );
  const readResources = yield* resolveAggregateProjectionView({
    key,
    aggregateRelease,
  });
  tx.run(sql.raw('PRAGMA defer_foreign_keys = ON;'));
  const { schema } = aggregateProjectionDbConfig;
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

  // Capture the authorized view before replay. A relation can change visibility
  // even for a row the command never touched.
  let selectionDenied = head?.selectionDenied ?? false;
  const before = selectionDenied ? [] : yield* readResources(tx);

  // Validate before skipping duplicates. Repeating outgoing operations here
  // would dispatch work already owned by the original execution.
  for (const input of rows) {
    const { evaluatedCommand, modelOperations } =
      yield* prepareEvaluatedCommandForReplay({ input, aggregateRelease, key });
    const { aggregateIndex, id, outcome } = evaluatedCommand;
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

    selectionDenied = observation._tag === 'ActorAccessDenied';
  }

  // A retry has no new range. An empty net delta still advances the head.
  if (through === from) return null;
  const after = selectionDenied ? [] : yield* readResources(tx);
  const delta = makeSelectedResourceDelta({ before, after });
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
