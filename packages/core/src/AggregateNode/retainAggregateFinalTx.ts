import { makeZerospinError } from '@zerospin/error';
import { eq, sql } from 'drizzle-orm';
import type { SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { AggregateExposedCommandSchema } from '../aggregateSession/AggregateActorCommandSchema/AggregateActorCommandSchema.ts';
import type { IAggregateExposedCommand } from '../aggregateSession/types.ts';
import { BrowserCommandSchema } from '../contracts/BrowserCommandSchema.ts';
import { ActorDeltaSchema } from '../models/ActorDeltaSchema.ts';
import type { IAnyModels } from '../models/types.ts';
import { applyNodeResourceDeltaTx } from '../Node/applyNodeResourceDeltaTx.ts';

import {
  aggregateNodeTables,
  type IAggregateNodeTables,
} from './aggregateNodeTables.ts';
import { hasAggregateNodeCheckpoint } from './hasAggregateNodeCheckpoint.ts';
import { readAggregateNodeIndexes } from './readAggregateNodeIndexes.ts';
import { readAggregateNodeMetadata } from './readAggregateNodeMetadata.ts';
import { readAggregateFinalCommand } from './readAggregateNodeRecord.ts';

/*
 * AggregateNode commits selected history and producer progress together.
 * 1. Match private completion to the originating push.
 * 2. Distinguish exact redelivery from conflicting history.
 * 3. Append the final and advance only the covered checkpoints.
 */
export async function retainAggregateFinalTx(props: {
  db: SqliteRemoteDatabase;
  nodeTables?: IAggregateNodeTables;
  models: IAnyModels;
  tables: Record<string, SQLiteTable>;
  command: IAggregateExposedCommand;
  applyDelta?: boolean;
  standalone?: boolean;
}) {
  const nodeTables = props.nodeTables ?? aggregateNodeTables;
  const aggregateNodeMetadata = nodeTables.metadata;
  const aggregateNodeCommands = nodeTables.commands;
  const {
    db,
    models,
    tables,
    applyDelta = true,
    command: inputCommand,
  } = props;
  const { pushIndex, ...command } = Schema.decodeUnknownSync(
    Schema.toType(AggregateExposedCommandSchema),
    { onExcessProperty: 'error' },
  )(inputCommand);
  const metadata = await readAggregateNodeMetadata(db, nodeTables);
  if (
    !hasAggregateNodeCheckpoint(metadata) ||
    !Number.isSafeInteger(command.aggregateIndex) ||
    command.aggregateIndex < 1 ||
    !/^[a-f0-9]{64}$/u.test(command.dispositionChainHash)
  ) {
    throw makeZerospinError({
      code: 'node-execution-checkpoint-invalid',
    });
  }

  // 1 — A connected final may be the first evidence of the Chain-assigned ID.
  // Bind it in this transaction so replay can retire the right prediction.
  if (pushIndex !== undefined) {
    const [original] = await db
      .select()
      .from(aggregateNodeCommands)
      .where(eq(aggregateNodeCommands.pushIndex, pushIndex));
    if (
      original === undefined ||
      original.commandName !== command.commandName ||
      (original.id !== null && original.id !== command.id)
    ) {
      throw makeZerospinError('node-outcome-conflict');
    }
    if (original.id === null && !props.standalone) {
      await db
        .update(aggregateNodeCommands)
        .set({ id: command.id })
        .where(eq(aggregateNodeCommands.nodeIndex, original.nodeIndex));
    }
  }

  // 2 — A duplicate must agree on the complete exposed command, including failure.
  const [retainedFinal] = await db
    .select()
    .from(aggregateNodeCommands)
    .where(
      sql`${aggregateNodeCommands.aggregateIndex} = ${command.aggregateIndex} OR (${aggregateNodeCommands.id} = ${command.id} AND ${aggregateNodeCommands.aggregateIndex} IS NOT NULL)`,
    );
  if (retainedFinal !== undefined) {
    const {
      nodeId: _nodeId,
      nodeIndex: _nodeIndex,
      ...retained
    } = readAggregateFinalCommand(retainedFinal, metadata.nodeId);
    if (!isEqual(retained, command)) {
      throw makeZerospinError({ code: 'node-outcome-conflict' });
    }
    return false;
  }
  if (
    command.aggregateIndex > metadata.aggregateIndex + 1 ||
    (command.aggregateIndex === metadata.aggregateIndex &&
      command.dispositionChainHash !== metadata.dispositionChainHash)
  ) {
    throw makeZerospinError({
      code: 'node-execution-gap',
      extra: { expectedAggregateIndex: metadata.aggregateIndex + 1 },
    });
  }

  // 3 — A historical final can close a private gap even when its resource
  // changes are already present in a newer snapshot. Never reapply that delta.
  const indexes = await readAggregateNodeIndexes(db, nodeTables);
  const nodeIndex = indexes.nodeIndex + 1;
  if (
    !Number.isSafeInteger(nodeIndex) ||
    nodeIndex < 1 ||
    nodeIndex >= Number.MAX_SAFE_INTEGER
  ) {
    throw makeZerospinError({ code: 'node-index-invalid' });
  }
  await db.insert(aggregateNodeCommands).values({
    nodeIndex,
    id: command.id,
    commandName: command.commandName,
    aggregateIndex: command.aggregateIndex,
    dispositionChainHash: command.dispositionChainHash,
    exposedDelta: Schema.encodeSync(ActorDeltaSchema)(command.delta),
    failure: Schema.encodeSync(BrowserCommandSchema.fields.failure)(
      command.failure,
    ),
  });
  if (applyDelta && command.aggregateIndex > metadata.aggregateIndex) {
    await applyNodeResourceDeltaTx({
      db,
      tables,
      models,
      delta: command.delta,
    });
  }
  await db.update(aggregateNodeMetadata).set({
    admittedThroughPushIndex: Math.max(
      metadata.admittedThroughPushIndex,
      pushIndex ?? 0,
    ),
    ...(command.aggregateIndex > metadata.aggregateIndex
      ? {
          aggregateIndex: command.aggregateIndex,
          dispositionChainHash: command.dispositionChainHash,
        }
      : {}),
  });
  return true;
}
