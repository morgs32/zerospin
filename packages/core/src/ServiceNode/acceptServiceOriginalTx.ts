import {
  makeNodeCommandInputConflictError,
  makeZerospinError,
} from '@zerospin/error';
import { and, eq, isNotNull } from 'drizzle-orm';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { assertSameNodeCommand } from '../Node/assertSameNodeCommand.ts';
import { sessionKey } from '../Node/sessionKey.ts';

import { hasServiceNodeCheckpoint } from './hasServiceNodeCheckpoint.ts';
import { readServiceNodeIndexes } from './readServiceNodeIndexes.ts';
import { readServiceNodeMetadata } from './readServiceNodeMetadata.ts';
import { readServiceNodeCommand } from './readServiceNodeRecord.ts';
import { ServiceNodeCommandSchema } from './ServiceNodeCommandSchema.ts';
import {
  serviceNodeTables,
  type IServiceNodeTables,
} from './serviceNodeTables.ts';
import type { IServiceNodeCommand, IServiceNodeDefinition } from './types.ts';

const decodeOriginal = Schema.decodeUnknownOption(
  Schema.toType(ServiceNodeCommandSchema),
  { onExcessProperty: 'error' },
);

/*
 * Retain a session submission in ServiceNode before any execution reply.
 * 1. Recover an exact retry on the same producer.
 * 2. Check new input against the bound session and contract.
 * 3. Allocate append and producer positions with the original.
 */
export async function acceptServiceOriginalTx(props: {
  db: SqliteRemoteDatabase;
  nodeTables?: IServiceNodeTables;
  definition: IServiceNodeDefinition;
  command: IServiceNodeCommand;
  blockedWork(): boolean;
  expectedNodeId?: string;
}) {
  const nodeTables = props.nodeTables ?? serviceNodeTables;
  const serviceNodeCommands = nodeTables.commands;
  const { db, definition, blockedWork, expectedNodeId, command } = props;

  if (decodeOriginal(command)._tag === 'None') {
    throw makeNodeCommandInputConflictError();
  }

  // 1 — A tab can lose its reply after commit. Recover the same allocation
  // even when the Node has since stopped accepting new work.
  const metadata = await readServiceNodeMetadata(db, nodeTables);
  if (expectedNodeId !== undefined && metadata.nodeId !== expectedNodeId) {
    throw makeZerospinError('outbox-source-replaced');
  }
  if (metadata.sessionKey !== (await sessionKey(definition.identity))) {
    throw makeZerospinError('node-storage-identity-mismatch');
  }
  const [original] = await db
    .select()
    .from(serviceNodeCommands)
    .where(
      and(
        isNotNull(serviceNodeCommands.pushIndex),
        eq(serviceNodeCommands.sessionId, command.sessionId),
        eq(serviceNodeCommands.sessionIndex, command.sessionIndex),
      ),
    )
    .limit(1);
  if (original) {
    const retainedCommand = readServiceNodeCommand(
      original,
      metadata.nodeId,
      definition,
    );
    assertSameNodeCommand(retainedCommand, command);
    return { original: retainedCommand, appended: false };
  }

  // 2 — The Service binding supplies the claims and contract version on retry.
  // Retaining another identity's command would change its meaning on read.
  if (command.nodeId !== null) {
    throw makeZerospinError('session-snapshot-acknowledged-command-missing');
  }
  if (!hasServiceNodeCheckpoint(metadata) || blockedWork()) {
    throw makeZerospinError({ code: 'node-staging-blocked' });
  }
  const identity = definition.identity;
  if (
    command.serviceName !== identity.serviceName ||
    command.actorName !== identity.actorName ||
    command.actorVersion !== identity.actorVersion ||
    command.sessionName !== identity.sessionName ||
    !isEqual(command.claims, identity.claims)
  ) {
    throw makeZerospinError({ code: 'node-command-identity-mismatch' });
  }
  const contract = definition.lock.contracts[command.commandName];
  if (
    !Object.hasOwn(definition.lock.contracts, command.commandName) ||
    contract === undefined ||
    contract.commandName !== command.commandName ||
    contract.version !== command.contractVersion
  ) {
    throw makeZerospinError('node-command-contract-mismatch');
  }

  // 3 — Finals also consume nodeIndex. Only originals advance pushIndex.
  const indexes = await readServiceNodeIndexes(db, nodeTables);
  const nodeIndex = indexes.nodeIndex + 1;
  const pushIndex = indexes.pushIndex + 1;
  if (
    !Number.isSafeInteger(nodeIndex) ||
    nodeIndex < 1 ||
    nodeIndex >= Number.MAX_SAFE_INTEGER ||
    !Number.isSafeInteger(pushIndex) ||
    pushIndex < 1 ||
    pushIndex >= Number.MAX_SAFE_INTEGER
  ) {
    throw makeZerospinError({ code: 'node-index-invalid' });
  }
  const [inserted] = await db
    .insert(serviceNodeCommands)
    .values({
      sessionId: command.sessionId,
      sessionIndex: command.sessionIndex,
      commandName: command.commandName,
      payload: command.payload,
      stagingOutcome: command.stagingOutcome,
      nodeIndex,
      pushIndex,
    })
    .returning();
  return {
    original: readServiceNodeCommand(inserted!, metadata.nodeId, definition),
    appended: true,
  };
}
