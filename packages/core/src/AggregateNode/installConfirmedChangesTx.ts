import { makeZerospinError } from '@zerospin/error';
import { eq, sql } from 'drizzle-orm';
import { isEqual } from 'es-toolkit';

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
import { readAggregateNodeMetadata } from './readAggregateNodeMetadata.ts';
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
  const metadata = await readAggregateNodeMetadata(db);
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
  const checkpoint = hasAggregateNodeCheckpoint(metadata)
    ? {
        aggregateIndex: metadata.aggregateIndex,
        dispositionChainHash: metadata.dispositionChainHash,
      }
    : null;
  const outcomeIndex = await readAggregateNodeOutcomeIndex(
    db,
    pagedAggregateTables,
  );
  return { metadata, base: { checkpoint, view, outcomeIndex, needsSnapshot } };
}

async function installOriginalOutcomes(
  storage: AggregateNodeStorage,
  nodeId: string,
  base: IConfirmedBase,
  changes: IConfirmedChanges,
) {
  const { db, definition } = storage;
  const { checkpoint, resolutions, coveredBounds } = changes;
  // A covered range can omit a push whose retained outcome still pins an endpoint.
  for (const bound of coveredBounds ?? []) {
    const [retained] = await db
      .select({ dispositionChainHash: commands.dispositionChainHash })
      .from(commands)
      .where(eq(commands.aggregateIndex, bound.aggregateIndex));
    if (
      retained &&
      retained.dispositionChainHash !== bound.dispositionChainHash
    ) {
      throw makeZerospinError('node-outcome-conflict');
    }
  }
  const evidence = [];
  let outcomeIndex = base.outcomeIndex;
  let previous = 0;
  let previousPush = 0;
  for (const resolution of resolutions) {
    const {
      pushIndex,
      aggregateIndex,
      dispositionChainHash,
      id,
      outcome,
      identity,
      ...addressed
    } = resolution;
    const [row] = await db
      .select()
      .from(commands)
      .where(eq(commands.pushIndex, pushIndex));
    if (
      !row ||
      row.failure !== null ||
      (row.id && row.id !== id) ||
      (previousPush && pushIndex !== previousPush + 1) ||
      pushIndex > outcomeIndex + 1 ||
      aggregateIndex <= previous ||
      aggregateIndex > checkpoint.aggregateIndex ||
      (aggregateIndex === checkpoint.aggregateIndex &&
        dispositionChainHash !== checkpoint.dispositionChainHash) ||
      (aggregateIndex === base.checkpoint?.aggregateIndex &&
        dispositionChainHash !== base.checkpoint.dispositionChainHash)
    ) {
      throw makeZerospinError('node-outcome-conflict');
    }
    previous = aggregateIndex;
    previousPush = pushIndex;
    const original = readAggregateNodeCommand(
      { ...row, id },
      nodeId,
      definition,
    );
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
    const retained = readAggregateSubmission(storage, row, nodeId);
    if (pushIndex <= outcomeIndex) {
      if (
        retained.aggregateIndex !== aggregateIndex ||
        retained.dispositionChainHash !== dispositionChainHash ||
        !isEqual(retained.outcome, outcome)
      ) {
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
  needsSnapshot: boolean;
  assertCurrent(): void;
}) {
  const { storage, nodeId, base, changes, needsSnapshot, assertCurrent } =
    props;
  const { db, readTableDefinitions, sessionDefinition, tables } = storage;
  assertCurrent();
  const current = await readConfirmedBase(storage, nodeId, needsSnapshot);
  if (!isEqual(base, current.base) || (needsSnapshot && !changes.replace)) {
    throw makeZerospinError('node-execution-checkpoint-invalid');
  }
  const { checkpoint, delta, replace, view } = changes;
  const { metadata } = current;
  if (replace) await validateOriginals(storage);
  const { evidence, outcomeIndex } = await installOriginalOutcomes(
    storage,
    nodeId,
    base,
    changes,
  );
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
  if (!Number.isSafeInteger(nodeIndex)) {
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
