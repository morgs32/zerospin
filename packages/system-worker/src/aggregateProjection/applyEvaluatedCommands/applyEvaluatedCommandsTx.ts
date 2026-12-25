import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { applyDeferredOperationTx } from '@zerospin/core/contracts/applyOperationTx';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import { sessionIdentity } from '@zerospin/core/identity/sameSessionIdentity';
import { makeSelectedResourceDelta } from '@zerospin/core/models/reads/makeSelectedResourceDelta';
import { makeZerospinError } from '@zerospin/error';
import { eq, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import {
  advanceDispositionChainHash,
  genesisDispositionChainHash,
} from '../../aggregateDispositionChainHash/aggregateDispositionChainHash.js';
import type { IEvaluatedAggregateCommand } from '../../AggregateVersionChain/evaluatedAggregateCommand.js';
import { aggregateProjectionDbConfig } from '../aggregateProjectionDbConfig.js';
import {
  resolveAggregateProjectionView,
  type IAggregateProjectionKey,
} from '../resolveAggregateProjectionView.js';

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
    aggregateRelease: IAnyAggregateRelease;
    key: IAggregateProjectionKey;
  },
) {
  const { rows, aggregateRelease, key } = props;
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
  let cursor = head?.aggregateIndex ?? 0;
  let dispositionChainHash =
    head?.dispositionChainHash ?? genesisDispositionChainHash();

  // 1 — Retried positions consume no space. A fresh refusal still needs a row.
  const freshCount = new Set(
    rows
      .filter(row => row.aggregateIndex > cursor)
      .map(row => row.aggregateIndex),
  ).size;
  if (freshCount > 64) {
    return yield* makeZerospinError('projection-publication-batch-too-large');
  }
  const pendingCount =
    tx
      .select({ count: sql<number>`COUNT(*)` })
      .from(schema.exposedCommandOutbox)
      .get()?.count ?? 0;
  if (pendingCount + freshCount > 64) {
    return yield* makeZerospinError('projection-publication-backlog-full');
  }

  // 2 — A relation can change visibility even for a row the command never touched.
  let previousSelectedResources = yield* readResources(tx);

  // 3 — Validate before skipping duplicates. Repeating outgoing operations here
  // would dispatch work already owned by the original execution.
  for (const input of rows) {
    const { evaluatedCommand, modelOperations } =
      yield* prepareEvaluatedCommandForReplay({ input, aggregateRelease, key });
    const { aggregateIndex, id, commandName, outcome } = evaluatedCommand;
    // AggregateVersionChain has already fixed command identity at repeated positions.
    if (aggregateIndex <= cursor) continue;
    if (aggregateIndex !== cursor + 1) {
      return yield* makeZerospinError('projection-result-index-gap');
    }

    const nextDispositionChainHash = advanceDispositionChainHash({
      previousDispositionChainHash: dispositionChainHash,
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

    // 4 — An empty delta can resolve an Actor push and advance the projection checkpoint.
    const nextSelectedResources = yield* readResources(tx);
    const delta = makeSelectedResourceDelta({
      before: previousSelectedResources,
      after: nextSelectedResources,
    });
    const checkpoint = {
      aggregateIndex,
      dispositionChainHash: nextDispositionChainHash,
    };
    const publication = { ...checkpoint, id, commandName, delta };
    const commandResolution =
      evaluatedCommand.kind === 'actor' &&
      evaluatedCommand.origin === 'session' &&
      evaluatedCommand.aggregateVersion === key.aggregateVersion &&
      evaluatedCommand.actorName === key.actorName &&
      evaluatedCommand.actorVersion === key.actorVersion &&
      // A role can change the selected rows. Keep the stable recipient so
      // each attachment can recover only its own progress across views.
      (aggregateRelease.actors[key.actorName]?.authentication?.identity !==
        undefined ||
        evaluatedCommand.claims.userId === key.userId) &&
      evaluatedCommand.claims.aggregateId === key.aggregateId
        ? {
            nodeId: evaluatedCommand.nodeId,
            pushIndex: evaluatedCommand.pushIndex,
            sessionName: evaluatedCommand.sessionName,
            claims: sessionIdentity(evaluatedCommand.claims),
            failure:
              outcome.result._tag === 'Failure' ? outcome.result.failure : null,
          }
        : null;
    const row = yield* tables.exposedCommandOutbox
      .encodeRow({ ...publication, commandResolution })
      .pipe(Effect.orDie);
    tx.insert(schema.exposedCommandOutbox).values(row).run();

    // Advancing without the frozen publication would skip this delta on retry.
    tx.insert(schema.materializationHead)
      .values({ singletonId: 1, ...checkpoint })
      .onConflictDoUpdate({
        target: schema.materializationHead.singletonId,
        set: checkpoint,
      })
      .run();

    cursor = aggregateIndex;
    dispositionChainHash = nextDispositionChainHash;
    previousSelectedResources = nextSelectedResources;
  }
});
