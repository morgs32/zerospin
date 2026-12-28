import { makeZerospinError, PublicFailureSchema } from '@zerospin/error';
import { and, eq, gt, isNotNull } from 'drizzle-orm';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import type { IAggregateNodeTables } from '../AggregateNode/aggregateNodeTables.ts';
import type { IServiceNodeTables } from '../ServiceNode/serviceNodeTables.ts';

import type { INodeStatus } from './types.ts';

type ICommands =
  | IAggregateNodeTables['commands']
  | IServiceNodeTables['commands'];

/** A refused push blocks the producer. A resource repair may have rewound its admission cursor. */
export async function readAdmissionRejection(
  db: SqliteRemoteDatabase,
  commands: ICommands,
  admittedThroughPushIndex: number,
): Promise<INodeStatus['admissionRejection']> {
  const [row] = await db
    .select({
      id: commands.id,
      sessionId: commands.sessionId,
      sessionIndex: commands.sessionIndex,
      commandName: commands.commandName,
      failure: commands.failure,
    })
    .from(commands)
    .where(
      and(
        gt(commands.pushIndex, admittedThroughPushIndex),
        isNotNull(commands.failure),
      ),
    )
    .limit(1);
  if (!row) return null;
  const { id, sessionId, sessionIndex, commandName, failure } = row;
  if (id !== null || sessionId === null || sessionIndex === null) {
    throw makeZerospinError('node-command-input-missing');
  }
  return {
    sessionId,
    sessionIndex,
    commandName,
    failure: Schema.decodeUnknownSync(PublicFailureSchema)(failure),
  };
}

/** Record only a refusal of the outstanding original. No new Node position or Chain ID is allocated. */
export async function retainAdmissionRejectionTx(props: {
  db: SqliteRemoteDatabase;
  commands: ICommands;
  admittedThroughPushIndex: number;
  rejection: NonNullable<INodeStatus['admissionRejection']>;
}) {
  const { db, commands, admittedThroughPushIndex, rejection } = props;
  const [row] = await db
    .select()
    .from(commands)
    .where(eq(commands.pushIndex, admittedThroughPushIndex + 1));
  if (
    !row ||
    row.id !== null ||
    row.sessionId !== rejection.sessionId ||
    row.sessionIndex !== rejection.sessionIndex ||
    row.commandName !== rejection.commandName ||
    (row.failure !== null && !isEqual(row.failure, rejection.failure))
  ) {
    throw makeZerospinError('node-admission-conflict');
  }
  if (row.failure === null) {
    await db
      .update(commands)
      .set({
        failure: Schema.encodeSync(PublicFailureSchema)(rejection.failure),
      })
      .where(eq(commands.nodeIndex, row.nodeIndex));
  }
}
