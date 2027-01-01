import { makeZerospinError } from '@zerospin/error';
import { eq, sql } from 'drizzle-orm';
import { isEqual } from 'es-toolkit';

import { encodeCommandOutcomeColumns } from '../contracts/commandOutcomeColumns.ts';
import { quoteSqliteIdentifier } from '../drizzle/definition/compileSqliteTableDefinition.ts';
import { applyNodeResourceDeltaTx } from '../Node/applyNodeResourceDeltaTx.ts';
import { sessionKey } from '../Node/sessionKey.ts';

import { hasServiceNodeCheckpoint } from './hasServiceNodeCheckpoint.ts';
import {
  readServiceView,
  serviceViewDeclarations,
  type IServiceConfirmedStorage,
} from './openPagedServiceStorage.ts';
import { readServiceNodeIndexes } from './readServiceNodeIndexes.ts';
import { readServiceNodeMetadata } from './readServiceNodeMetadata.ts';
import { readPagedServiceOutcomeIndex } from './readServiceNodeOutcomeIndex.ts';
import {
  readServiceExecution,
  readServiceNodeCommand,
} from './readServiceNodeRecord.ts';
import { serviceNodeTables, serviceView } from './serviceNodeTables.ts';
import type {
  IConfirmedBase,
  IConfirmedChanges,
} from './stageConfirmedServiceChanges.ts';

const { commands, metadata: metadataTable } = serviceNodeTables;

export async function readConfirmedServiceBase(
  storage: IServiceConfirmedStorage,
  nodeId: string,
  needsSnapshot: boolean,
) {
  const { db, definition } = storage;
  const metadata = await readServiceNodeMetadata(db);
  if (
    metadata.nodeId !== nodeId ||
    metadata.sessionKey !== (await sessionKey(definition.identity))
  ) {
    throw makeZerospinError('node-storage-identity-mismatch');
  }
  const { declarations, view } = await readServiceView(db, nodeId);
  if (!needsSnapshot && declarations !== serviceViewDeclarations(storage)) {
    throw makeZerospinError('node-storage-identity-mismatch');
  }
  const checkpoint = hasServiceNodeCheckpoint(metadata)
    ? {
        serviceIndex: metadata.serviceIndex,
        dispositionChainHash: metadata.dispositionChainHash,
      }
    : null;
  const outcomeIndex = await readPagedServiceOutcomeIndex(db);
  return { metadata, base: { checkpoint, view, outcomeIndex, needsSnapshot } };
}

async function installOriginalOutcomes(props: {
  storage: IServiceConfirmedStorage;
  nodeId: string;
  base: IConfirmedBase;
  changes: IConfirmedChanges;
}) {
  const { storage, nodeId, base, changes } = props;
  const { db, definition } = storage;
  const { checkpoint, resolutions } = changes;
  const [prior] = base.outcomeIndex
    ? await db
        .select()
        .from(commands)
        .where(eq(commands.pushIndex, base.outcomeIndex))
    : [];
  let previousPosition = prior?.executedServiceIndex ?? 0;
  if (
    previousPosition > checkpoint.serviceIndex ||
    (previousPosition === checkpoint.serviceIndex &&
      prior &&
      prior.executedDispositionChainHash !== checkpoint.dispositionChainHash)
  ) {
    throw makeZerospinError('node-outcome-conflict');
  }
  const evidence = [];
  let outcomeIndex = base.outcomeIndex;
  for (const resolution of resolutions) {
    const {
      pushIndex,
      id,
      serviceIndex,
      dispositionChainHash,
      outcome,
      identity,
      ...addressed
    } = resolution;
    if (
      pushIndex !== outcomeIndex + 1 ||
      serviceIndex <= previousPosition ||
      serviceIndex > checkpoint.serviceIndex ||
      (serviceIndex === checkpoint.serviceIndex &&
        dispositionChainHash !== checkpoint.dispositionChainHash) ||
      (serviceIndex === base.checkpoint?.serviceIndex &&
        dispositionChainHash !== base.checkpoint.dispositionChainHash)
    ) {
      throw makeZerospinError('node-outcome-conflict');
    }
    const [row] = await db
      .select()
      .from(commands)
      .where(eq(commands.pushIndex, pushIndex));
    const [owner] = await db
      .select({ pushIndex: commands.pushIndex })
      .from(commands)
      .where(eq(commands.id, id));
    if (
      !row ||
      row.failure !== null ||
      (row.id !== null && row.id !== id) ||
      (owner && owner.pushIndex !== pushIndex) ||
      readServiceExecution(row) !== null
    ) {
      throw makeZerospinError('node-outcome-conflict');
    }
    const original = readServiceNodeCommand({ ...row, id }, nodeId, definition);
    const {
      claims,
      stagingOutcome: _staged,
      nodeIndex: _index,
      pushIndex: _push,
      id: _id,
      ...expected
    } = original;
    if (
      !isEqual(addressed, {
        ...expected,
        serviceVersion: definition.identity.serviceVersion,
      }) ||
      !isEqual(identity, claims.identity)
    ) {
      throw makeZerospinError('node-outcome-conflict');
    }
    const stored = {
      id,
      executedServiceIndex: serviceIndex,
      executedDispositionChainHash: dispositionChainHash,
      ...encodeCommandOutcomeColumns(outcome),
    };
    readServiceExecution({ ...row, ...stored });
    await db
      .update(commands)
      .set(stored)
      .where(eq(commands.pushIndex, pushIndex));
    evidence.push({
      original,
      resolution: {
        id,
        commandName: original.commandName,
        serviceIndex,
        failure: outcome._tag === 'Failure' ? outcome.failure : null,
      },
    });
    previousPosition = serviceIndex;
    outcomeIndex = pushIndex;
  }
  return { evidence, outcomeIndex };
}

/** Recheck the captured base under the gate before committing any part of a transfer. */
export async function installConfirmedServiceChangesTx(props: {
  storage: IServiceConfirmedStorage;
  nodeId: string;
  base: IConfirmedBase;
  changes: IConfirmedChanges;
  needsSnapshot: boolean;
  assertCurrent(): void;
}) {
  const { storage, nodeId, base, changes, needsSnapshot, assertCurrent } =
    props;
  const { db, tables, readTableDefinitions, sessionDefinition } = storage;
  assertCurrent();
  const current = await readConfirmedServiceBase(
    storage,
    nodeId,
    needsSnapshot,
  );
  if (!isEqual(base, current.base) || (needsSnapshot && !changes.replace)) {
    throw makeZerospinError('node-execution-checkpoint-invalid');
  }
  const { checkpoint, delta, replace, view } = changes;
  const { evidence, outcomeIndex } = await installOriginalOutcomes(props);
  if (!replace && !evidence.length && isEqual(base.checkpoint, checkpoint)) {
    if (delta.upserted.length || delta.deleted.length) {
      throw makeZerospinError('node-resource-page-invalid');
    }
    return;
  }
  if (replace) {
    for (const table of readTableDefinitions) {
      await db.run(
        sql.raw('DROP TABLE IF EXISTS ' + quoteSqliteIdentifier(table.name)),
      );
      await db.run(sql.raw(table.createTable));
      for (const index of table.indexes) await db.run(sql.raw(index.sql));
    }
  }
  const indexes = await readServiceNodeIndexes(db, serviceNodeTables, true);
  const nodeIndex = indexes.nodeIndex + 1;
  if (!Number.isSafeInteger(nodeIndex)) {
    throw makeZerospinError('node-index-invalid');
  }
  await applyNodeResourceDeltaTx({ db, tables, sessionDefinition, delta });
  const progress = {
    ...checkpoint,
    admittedThroughPushIndex: Math.max(
      outcomeIndex,
      current.metadata.admittedThroughPushIndex,
    ),
  };
  await db.update(metadataTable).set(progress);
  await db.update(serviceView).set({
    nodeIndex,
    view,
    declarations: serviceViewDeclarations(storage),
  });
  assertCurrent();
  return {
    progress: {
      metadata: { ...current.metadata, ...progress },
      nodeIndex,
      pushIndex: indexes.pushIndex,
      outcomeIndex,
    },
    evidence,
    deltas: [delta],
  };
}
