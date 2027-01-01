import { makeZerospinError } from '@zerospin/error';
import { eq, sql } from 'drizzle-orm';
import { isEqual } from 'es-toolkit';

import type { IAggregatePushResolution } from '../aggregateSession/AggregatePushResolutionSchema.ts';
import type { IAggregateCheckpoint } from '../aggregateSession/AggregateResourceChangesSchema.ts';
import { encodeCommandOutcomeColumns } from '../contracts/commandOutcomeColumns.ts';
import { quoteSqliteIdentifier } from '../drizzle/definition/compileSqliteTableDefinition.ts';
import { applyNodeResourceDeltaTx } from '../Node/applyNodeResourceDeltaTx.ts';
import { sessionKey } from '../Node/sessionKey.ts';

import type { AggregateNodeStorage } from './AggregateNodeStorage.ts';
import {
  aggregateNodeMetadata,
  aggregateView,
  aggregateSubmissions as commands,
  pagedAggregateTables,
} from './aggregateNodeTables.ts';
import { hasAggregateNodeCheckpoint } from './hasAggregateNodeCheckpoint.ts';
import {
  readAggregateView,
  validateOriginals,
  viewDeclarations,
} from './openPagedAggregateStorage.ts';
import { readAggregateNodeIndexes } from './readAggregateNodeIndexes.ts';
import {
  isAggregateNodeCheckpointValid,
  readAggregateNodeMetadata,
  readAggregateNodeProducerMetadata,
} from './readAggregateNodeMetadata.ts';
import { readAggregateNodeOutcomeIndex } from './readAggregateNodeOutcomeIndex.ts';
import { readAggregateNodeCommand } from './readAggregateNodeRecord.ts';
import { readAggregateSubmission } from './readAggregateSubmission.ts';
import type {
  IConfirmedBase,
  IConfirmedChanges,
} from './stageConfirmedChanges.ts';

export async function readConfirmedBase(
  storage: AggregateNodeStorage,
  nodeId: string,
  needsSnapshot: boolean,
) {
  const { db, definition } = storage;
  const metadata = await (needsSnapshot
    ? readAggregateNodeProducerMetadata(db)
    : readAggregateNodeMetadata(db));
  if (
    metadata.nodeId !== nodeId ||
    metadata.sessionKey !== (await sessionKey(definition.identity)) ||
    metadata.aggregateId !== definition.identity.aggregateId
  ) {
    throw makeZerospinError('node-storage-identity-mismatch');
  }
  const { declarations, view } = await readAggregateView(storage, nodeId);
  if (!needsSnapshot && declarations !== viewDeclarations(storage)) {
    throw makeZerospinError('node-storage-identity-mismatch');
  }
  const validCheckpoint = isAggregateNodeCheckpointValid(metadata);
  const storedCheckpoint = {
    aggregateIndex: metadata.aggregateIndex,
    dispositionChainHash: metadata.dispositionChainHash,
  };
  const checkpoint =
    validCheckpoint && hasAggregateNodeCheckpoint(metadata)
      ? {
          aggregateIndex: metadata.aggregateIndex,
          dispositionChainHash: metadata.dispositionChainHash,
        }
      : null;

  const outcomeIndex = await readAggregateNodeOutcomeIndex(
    db,
    pagedAggregateTables,
  );
  return {
    metadata,
    base: {
      checkpoint,
      view,
      outcomeIndex,
      needsSnapshot,
      ...(validCheckpoint ? {} : { damagedCheckpoint: storedCheckpoint }),
    },
  };
}

async function readBoundOriginal(
  storage: AggregateNodeStorage,
  nodeId: string,
  resolution: IAggregatePushResolution,
) {
  const {
    pushIndex,
    aggregateIndex: _position,
    dispositionChainHash: _hash,
    id,
    outcome: _outcome,
    identity,
    ...addressed
  } = resolution;
  const [row] = await storage.db
    .select()
    .from(commands)
    .where(eq(commands.pushIndex, pushIndex));
  if (!row || row.failure !== null || (row.id !== null && row.id !== id)) {
    throw makeZerospinError('node-outcome-conflict');
  }
  const { definition } = storage;
  const original = readAggregateNodeCommand({ ...row, id }, nodeId, definition);
  const {
    claims,
    stagingOutcome: _staged,
    nodeIndex: _index,
    pushIndex: _push,
    id: _id,
    ...expected
  } = original;
  if (!isEqual(addressed, expected) || !isEqual(identity, claims.identity)) {
    throw makeZerospinError('node-outcome-conflict');
  }
  return { row, original };
}

function matchesRetainedResolution(
  retained: ReturnType<typeof readAggregateSubmission>,
  resolution: IAggregatePushResolution,
) {
  return (
    retained.aggregateIndex === resolution.aggregateIndex &&
    retained.dispositionChainHash === resolution.dispositionChainHash &&
    isEqual(retained.outcome, resolution.outcome)
  );
}

async function installOriginalOutcomes(
  storage: AggregateNodeStorage,
  nodeId: string,
  base: IConfirmedBase,
  changes: IConfirmedChanges,
  liveRangeEndpoints: readonly IAggregateCheckpoint[],
) {
  const { db } = storage;
  const { checkpoint, resolutions } = changes;
  // Paging can replace the live delta, but corroborated endpoints still have to agree.
  for (const endpoint of liveRangeEndpoints) {
    if (
      checkpoint.aggregateIndex === endpoint.aggregateIndex &&
      checkpoint.dispositionChainHash !== endpoint.dispositionChainHash
    ) {
      throw makeZerospinError('node-execution-checkpoint-invalid');
    }
    const [retained] = await db
      .select({ dispositionChainHash: commands.dispositionChainHash })
      .from(commands)
      .where(eq(commands.aggregateIndex, endpoint.aggregateIndex));
    if (
      retained &&
      retained.dispositionChainHash !== endpoint.dispositionChainHash
    ) {
      throw makeZerospinError('node-outcome-conflict');
    }
  }
  const evidence = [];
  let outcomeIndex = base.outcomeIndex;
  let previous = 0;
  let previousPush = 0;
  for (const resolution of resolutions) {
    const { pushIndex, aggregateIndex, dispositionChainHash, id, outcome } =
      resolution;
    if (
      (previousPush && pushIndex !== previousPush + 1) ||
      pushIndex > outcomeIndex + 1 ||
      aggregateIndex <= previous ||
      aggregateIndex > checkpoint.aggregateIndex ||
      liveRangeEndpoints.some(
        endpoint =>
          endpoint.aggregateIndex === aggregateIndex &&
          endpoint.dispositionChainHash !== dispositionChainHash,
      ) ||
      (aggregateIndex === checkpoint.aggregateIndex &&
        dispositionChainHash !== checkpoint.dispositionChainHash) ||
      (aggregateIndex === base.checkpoint?.aggregateIndex &&
        dispositionChainHash !== base.checkpoint.dispositionChainHash)
    ) {
      throw makeZerospinError('node-outcome-conflict');
    }
    previous = aggregateIndex;
    previousPush = pushIndex;
    const { row, original } = await readBoundOriginal(
      storage,
      nodeId,
      resolution,
    );
    const retained = readAggregateSubmission(storage, row, nodeId);
    if (pushIndex <= outcomeIndex) {
      if (!matchesRetainedResolution(retained, resolution)) {
        throw makeZerospinError('node-outcome-conflict');
      }
      continue;
    }
    const [conflict] = await db
      .select({ pushIndex: commands.pushIndex })
      .from(commands)
      .where(eq(commands.id, id));
    const prior =
      outcomeIndex > 0
        ? (
            await db
              .select({ position: commands.aggregateIndex })
              .from(commands)
              .where(eq(commands.pushIndex, outcomeIndex))
          )[0]
        : undefined;
    if (
      (conflict && conflict.pushIndex !== pushIndex) ||
      (prior?.position ?? 0) >= aggregateIndex
    ) {
      throw makeZerospinError('node-outcome-conflict');
    }
    const stored = {
      id,
      aggregateIndex,
      dispositionChainHash,
      ...encodeCommandOutcomeColumns(outcome),
    };
    readAggregateSubmission(storage, { ...row, ...stored }, nodeId);
    await db
      .update(commands)
      .set(stored)
      .where(eq(commands.pushIndex, pushIndex));
    evidence.push({
      original,
      resolution: {
        id,
        commandName: original.commandName,
        aggregateIndex,
        failure: outcome._tag === 'Failure' ? outcome.failure : null,
      },
    });
    outcomeIndex = pushIndex;
  }
  return { evidence, outcomeIndex };
}

/** Rows, checkpoint and private evidence are one commit. Never apply a transfer over a changed base. */
export async function installConfirmedChangesTx(props: {
  storage: AggregateNodeStorage;
  nodeId: string;
  base: IConfirmedBase;
  changes: IConfirmedChanges;
  liveRangeEndpoints: readonly IAggregateCheckpoint[];
  discardedResolutions: readonly IAggregatePushResolution[];
  needsSnapshot: boolean;
  assertCurrent(): void;
}) {
  const {
    storage,
    nodeId,
    base,
    changes,
    liveRangeEndpoints,
    discardedResolutions,
    needsSnapshot,
    assertCurrent,
  } = props;
  const { db, readTableDefinitions, sessionDefinition, tables } = storage;
  assertCurrent();
  const current = await readConfirmedBase(storage, nodeId, needsSnapshot);
  if (!isEqual(base, current.base) || (needsSnapshot && !changes.replace)) {
    throw makeZerospinError('node-execution-checkpoint-invalid');
  }
  const { checkpoint, delta, replace, view } = changes;
  const { metadata } = current;
  if (replace) {
    const previousIndex = base.damagedCheckpoint?.aggregateIndex;
    if (
      previousIndex != null &&
      Number.isSafeInteger(previousIndex) &&
      checkpoint.aggregateIndex < previousIndex
    ) {
      throw makeZerospinError('node-execution-checkpoint-invalid');
    }
    // Only the newly authorized checkpoint can bound the retained journal when
    // the installed view is damaged. Revalidate it before changing any rows.
    await validateOriginals(
      storage,
      base.damagedCheckpoint ? checkpoint : undefined,
    );
  }
  const { evidence, outcomeIndex } = await installOriginalOutcomes(
    storage,
    nodeId,
    base,
    changes,
    liveRangeEndpoints,
  );
  // Compare the discarded frame with durable and newly staged outcomes in this transaction.
  for (const resolution of discardedResolutions) {
    const { row } = await readBoundOriginal(storage, nodeId, resolution);
    const retained = readAggregateSubmission(storage, row, nodeId);
    if (
      retained.outcome === null
        ? resolution.aggregateIndex <= checkpoint.aggregateIndex
        : !matchesRetainedResolution(retained, resolution)
    ) {
      throw makeZerospinError('node-outcome-conflict');
    }
  }
  if (!replace && !evidence.length && isEqual(base.checkpoint, checkpoint)) {
    return;
  }
  if (replace) {
    // These are only the selected resource tables. Recreate even incompatible layouts inside the install.
    for (const table of readTableDefinitions) {
      await db.run(
        sql.raw('DROP TABLE IF EXISTS ' + quoteSqliteIdentifier(table.name)),
      );
      await db.run(sql.raw(table.createTable));
      for (const index of table.indexes) await db.run(sql.raw(index.sql));
    }
  }
  const indexes = await readAggregateNodeIndexes(db, pagedAggregateTables);
  const nodeIndex = indexes.nodeIndex + 1;
  if (
    !Number.isSafeInteger(nodeIndex) ||
    nodeIndex >= Number.MAX_SAFE_INTEGER
  ) {
    throw makeZerospinError('node-index-invalid');
  }
  await applyNodeResourceDeltaTx({ db, tables, sessionDefinition, delta });
  const progress = {
    ...checkpoint,
    admittedThroughPushIndex: Math.max(
      outcomeIndex,
      metadata.admittedThroughPushIndex,
    ),
  };
  await db.update(aggregateNodeMetadata).set(progress);
  await db
    .update(aggregateView)
    .set({ nodeIndex, view, declarations: viewDeclarations(storage) });
  assertCurrent();
  return {
    progress: {
      metadata: { ...metadata, ...progress },
      nodeIndex,
      pushIndex: indexes.pushIndex,
      outcomeIndex,
    },
    evidence,
    deltas: [delta],
  };
}
