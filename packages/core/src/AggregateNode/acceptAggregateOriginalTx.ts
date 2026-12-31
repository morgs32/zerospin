import { makeZerospinError } from '@zerospin/error';
import { and, eq, isNotNull } from 'drizzle-orm';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';

import { matchesAggregateOriginal } from '../aggregateSession/sessionIdentityBindings.ts';
import type { IContractRelease } from '../contracts/types.ts';
import { assertNodeCommandPayload } from '../Node/assertNodeCommandPayload.ts';
import { assertSameNodeCommand } from '../Node/assertSameNodeCommand.ts';
import { sessionKey } from '../Node/sessionKey.ts';

import {
  aggregateNodeTables,
  type IAggregateNodeTables,
} from './aggregateNodeTables.ts';
import { hasAggregateNodeCheckpoint } from './hasAggregateNodeCheckpoint.ts';
import { readAggregateNodeIndexes } from './readAggregateNodeIndexes.ts';
import { readAggregateNodeMetadata } from './readAggregateNodeMetadata.ts';
import { readAggregateNodeCommand } from './readAggregateNodeRecord.ts';
import type {
  IAggregateNodeCommand,
  IAggregateNodeDefinition,
} from './types.ts';

/*
 * Retain a session submission in AggregateNode before any execution reply.
 * 1. Recover an exact retry on the same producer.
 * 2. Check new input against the bound session and contract.
 * 3. Allocate append and producer positions with the original.
 */
export async function acceptAggregateOriginalTx(props: {
  db: SqliteRemoteDatabase;
  nodeTables?: IAggregateNodeTables;
  definition: IAggregateNodeDefinition;
  command: IAggregateNodeCommand;
  release: IContractRelease | undefined;
  blockedWork(): boolean;
  expectedNodeId?: string | undefined;
  standalone?:
    | undefined
    | {
        storageKey: string;
        validate(command: IAggregateNodeCommand): Promise<void>;
      };
}) {
  const nodeTables = props.nodeTables ?? aggregateNodeTables;
  const aggregateNodeCommands = nodeTables.commands;
  const {
    db,
    definition,
    blockedWork,
    expectedNodeId,
    standalone,
    command,
    release,
  } = props;

  // 1 — A tab can lose its reply after commit. Recover the same allocation
  // even when the Node has since stopped accepting new work.
  const metadata = await readAggregateNodeMetadata(db, nodeTables);
  if (expectedNodeId !== undefined && metadata.nodeId !== expectedNodeId) {
    throw makeZerospinError(
      standalone === undefined
        ? 'outbox-source-replaced'
        : 'standalone-capability-stale',
    );
  }
  if (
    metadata.aggregateId !== definition.identity.aggregateId ||
    metadata.sessionKey !==
      (standalone?.storageKey ?? (await sessionKey(definition.identity)))
  ) {
    throw makeZerospinError('node-storage-identity-mismatch');
  }
  const [original] = await db
    .select()
    .from(aggregateNodeCommands)
    .where(
      and(
        isNotNull(aggregateNodeCommands.pushIndex),
        eq(aggregateNodeCommands.sessionId, command.sessionId),
        eq(aggregateNodeCommands.sessionIndex, command.sessionIndex),
      ),
    )
    .limit(1);
  if (original) {
    const retainedCommand = readAggregateNodeCommand(
      original,
      metadata.nodeId,
      definition,
      standalone !== undefined,
    );
    assertSameNodeCommand(retainedCommand, command);
    return { original: retainedCommand, appended: false };
  }

  // 2 — Standalone validates each original's claims against its Aggregate.
  // A connected original must also match the complete authenticated identity.
  if (command.nodeId !== null) {
    throw makeZerospinError('session-snapshot-acknowledged-command-missing');
  }
  if (!hasAggregateNodeCheckpoint(metadata) || blockedWork()) {
    throw makeZerospinError({ code: 'node-staging-blocked' });
  }
  await standalone?.validate(command);
  assertAggregateOriginalBinding(command, definition, standalone !== undefined);

  assertNodeCommandPayload(release, command);

  // 3 — Resource installations also consume nodeIndex. Only originals advance pushIndex.
  const indexes = await readAggregateNodeIndexes(db, nodeTables);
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
    .insert(aggregateNodeCommands)
    .values({
      sessionId: command.sessionId,
      sessionIndex: command.sessionIndex,
      commandName: command.commandName,
      payload: command.payload,
      claims: command.claims,
      stagingOutcome: command.stagingOutcome,
      nodeIndex,
      pushIndex,
    })
    .returning();
  return {
    original: readAggregateNodeCommand(
      inserted!,
      metadata.nodeId,
      definition,
      standalone !== undefined,
    ),
    appended: true,
  };
}

/** Verify the authored Aggregate, actor, claims, and contract version before retaining an original. */
function assertAggregateOriginalBinding(
  command: IAggregateNodeCommand,
  definition: IAggregateNodeDefinition,
  standalone = false,
) {
  const identity = definition.identity;
  if (
    command.aggregateId !== identity.aggregateId ||
    command.aggregateName !== identity.aggregateName ||
    command.aggregateVersion !== identity.aggregateVersion ||
    command.actorName !== identity.actorName ||
    command.actorVersion !== identity.actorVersion ||
    command.sessionName !== identity.sessionName ||
    (!standalone && !matchesAggregateOriginal(identity.claims, command.claims))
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
}
