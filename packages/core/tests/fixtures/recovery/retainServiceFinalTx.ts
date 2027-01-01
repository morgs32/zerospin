import { BrowserCommandSchema } from '@zerospin/core/contracts/BrowserCommandSchema';
import { encodeCommandOutcomeColumns } from '@zerospin/core/contracts/commandOutcomeColumns';
import { ActorDeltaSchema } from '@zerospin/core/models/ActorDeltaSchema';
import { applyNodeResourceDeltaTx } from '@zerospin/core/Node/applyNodeResourceDeltaTx';
import { bindNodeCommandIdTx } from '@zerospin/core/Node/bindNodeCommandIdTx';
import type { INodeSessionModels } from '@zerospin/core/Node/types';
import { hasServiceNodeCheckpoint } from '@zerospin/core/ServiceNode/hasServiceNodeCheckpoint';
import { readServiceNodeIndexes } from '@zerospin/core/ServiceNode/readServiceNodeIndexes';
import { readServiceNodeMetadata } from '@zerospin/core/ServiceNode/readServiceNodeMetadata';
import {
  readServiceExecution,
  readServiceNodeCommand,
} from '@zerospin/core/ServiceNode/readServiceNodeRecord';
import {
  serviceNodeTables,
  type IServiceNodeTables,
} from '@zerospin/core/ServiceNode/serviceNodeTables';
import type { IServiceNodeDefinition } from '@zerospin/core/ServiceNode/types';
import { makeZerospinError } from '@zerospin/error';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import type { SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import {
  readServiceFinalCommand,
  type IServiceExposedCommand,
  ServiceExposedCommandSchema,
} from './legacyServiceFinal.ts';

/*
 * ServiceNode commits selected history and producer progress together.
 * 1. Match private completion to the originating push.
 * 2. Distinguish exact redelivery from conflicting history.
 * 3. Append the final and advance only the covered checkpoints.
 */
export async function retainServiceFinalTx(props: {
  db: SqliteRemoteDatabase;
  nodeTables?: IServiceNodeTables;
  definition: IServiceNodeDefinition;
  sessionDefinition: INodeSessionModels;
  tables: Record<string, SQLiteTable>;
  command: IServiceExposedCommand;
  applyDelta?: boolean;
}) {
  const {
    nodeTables = serviceNodeTables,
    definition,
    db,
    sessionDefinition,
    tables,
    applyDelta = true,
    command: inputCommand,
  } = props;
  const serviceNodeMetadata = nodeTables.metadata;
  const serviceNodeCommands = nodeTables.commands;
  const { pushIndex, outcome, ...command } = Schema.decodeUnknownSync(
    Schema.toType(ServiceExposedCommandSchema),
    { onExcessProperty: 'error' },
  )(inputCommand);
  const metadata = await readServiceNodeMetadata(db, nodeTables);
  if (
    !hasServiceNodeCheckpoint(metadata) ||
    !Number.isSafeInteger(command.serviceIndex) ||
    command.serviceIndex < 1 ||
    !/^[a-f0-9]{64}$/u.test(command.dispositionChainHash)
  ) {
    throw makeZerospinError({
      code: 'node-execution-checkpoint-invalid',
    });
  }

  // 1 — A connected final may be the first evidence of the Chain-assigned ID.
  // Bind it in this transaction so replay can retire the right prediction.
  const [row] = await db
    .select()
    .from(serviceNodeCommands)
    .where(
      pushIndex === undefined
        ? and(
            isNotNull(serviceNodeCommands.pushIndex),
            eq(serviceNodeCommands.id, command.id),
          )
        : eq(serviceNodeCommands.pushIndex, pushIndex),
    )
    .limit(1);
  if (
    (pushIndex === undefined) !== (outcome === undefined) ||
    (row !== undefined) !== (pushIndex !== undefined) ||
    !isEqual(
      command.failure,
      outcome?._tag === 'Failure' ? outcome.failure : null,
    ) ||
    (row &&
      (row.failure !== null ||
        row.commandName !== command.commandName ||
        (row.id !== null && row.id !== command.id)))
  ) {
    throw makeZerospinError('node-outcome-conflict');
  }
  // Keep the original evidence through a selected-view repair. A late replay
  // may restore the selected row, but cannot replace a committed result.
  if (row && outcome) {
    const retained = readServiceExecution(row);
    if (retained === null) {
      await db
        .update(serviceNodeCommands)
        .set({
          executedServiceIndex: command.serviceIndex,
          executedDispositionChainHash: command.dispositionChainHash,
          ...encodeCommandOutcomeColumns(outcome),
        })
        .where(eq(serviceNodeCommands.nodeIndex, row.nodeIndex));
    } else if (
      row.executedServiceIndex !== command.serviceIndex ||
      row.executedDispositionChainHash !== command.dispositionChainHash ||
      !isEqual(retained, outcome)
    ) {
      throw makeZerospinError('node-outcome-conflict');
    }
  }
  const binding = row?.id === null;
  if (binding) {
    await bindNodeCommandIdTx({
      db,
      commands: serviceNodeCommands,
      nodeIndex: row.nodeIndex,
      id: command.id,
      conflict: 'node-outcome-conflict',
    });
  }
  const original =
    row &&
    readServiceNodeCommand(
      binding ? { ...row, id: command.id } : row,
      metadata.nodeId,
      definition,
    );
  if (original && original.id !== command.id) {
    throw makeZerospinError('node-outcome-conflict');
  }
  const evidence = original && {
    original,
    resolution: {
      id: command.id,
      commandName: command.commandName,
      serviceIndex: command.serviceIndex,
      failure: command.failure,
    },
  };

  // 2 — A duplicate must agree on the complete exposed command, including failure.
  const [retainedFinal] = await db
    .select()
    .from(serviceNodeCommands)
    .where(
      sql`${serviceNodeCommands.serviceIndex} = ${command.serviceIndex} OR (${serviceNodeCommands.id} = ${command.id} AND ${serviceNodeCommands.serviceIndex} IS NOT NULL)`,
    );
  if (retainedFinal !== undefined) {
    const {
      nodeId: _nodeId,
      nodeIndex: _nodeIndex,
      ...retained
    } = readServiceFinalCommand(retainedFinal, metadata.nodeId);
    if (!isEqual(retained, command)) {
      throw makeZerospinError({ code: 'node-outcome-conflict' });
    }
    if (!binding) return;
    // The selected final arrived before the producer association. Only the private gap is new.
    await db.update(serviceNodeMetadata).set({
      admittedThroughPushIndex: Math.max(
        metadata.admittedThroughPushIndex,
        original!.pushIndex,
      ),
    });
    return { evidence, delta: undefined };
  }
  if (
    command.serviceIndex > metadata.serviceIndex + 1 ||
    (command.serviceIndex === metadata.serviceIndex &&
      command.dispositionChainHash !== metadata.dispositionChainHash)
  ) {
    throw makeZerospinError({
      code: 'node-execution-gap',
      extra: { expectedServiceIndex: metadata.serviceIndex + 1 },
    });
  }

  // 3 — A historical final can close a private gap even when its resource
  // changes are already present in a newer snapshot. Never reapply that delta.
  const indexes = await readServiceNodeIndexes(db, nodeTables);
  const nodeIndex = indexes.nodeIndex + 1;
  if (
    !Number.isSafeInteger(nodeIndex) ||
    nodeIndex < 1 ||
    nodeIndex >= Number.MAX_SAFE_INTEGER
  ) {
    throw makeZerospinError({ code: 'node-index-invalid' });
  }
  await db.insert(serviceNodeCommands).values({
    nodeIndex,
    id: command.id,
    commandName: command.commandName,
    serviceIndex: command.serviceIndex,
    dispositionChainHash: command.dispositionChainHash,
    exposedDelta: Schema.encodeSync(ActorDeltaSchema)(command.delta),
    failure: Schema.encodeSync(BrowserCommandSchema.fields.failure)(
      command.failure,
    ),
  });
  if (applyDelta && command.serviceIndex > metadata.serviceIndex) {
    await applyNodeResourceDeltaTx({
      db,
      tables,
      sessionDefinition,
      delta: command.delta,
    });
  }
  await db.update(serviceNodeMetadata).set({
    admittedThroughPushIndex: Math.max(
      metadata.admittedThroughPushIndex,
      original?.pushIndex ?? 0,
    ),
    ...(command.serviceIndex > metadata.serviceIndex
      ? {
          serviceIndex: command.serviceIndex,
          dispositionChainHash: command.dispositionChainHash,
        }
      : {}),
  });
  return {
    evidence,
    delta:
      command.serviceIndex > metadata.serviceIndex ? command.delta : undefined,
  };
}
