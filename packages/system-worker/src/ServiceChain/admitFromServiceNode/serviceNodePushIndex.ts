import type { ServiceNodePushSchema } from '@zerospin/core/contracts/CommandSchema';
import type { ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { env } from 'cloudflare:workers';
import { and, eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import { isEqual } from 'es-toolkit';

import { readServiceCommandOccurrence } from '../readServiceCommandOccurrence.js';
import { serviceChainDbConfig } from '../serviceChainDbConfig.js';

/** Producer checkpoints survive removal of old command rows; they carry no outcome evidence. */
export const readServiceNodeProducer = Effect.fn('readServiceNodeProducer')(
  function* (
    db: Pick<ITx<typeof serviceChainDbConfig>, 'select'>,
    command: typeof ServiceNodePushSchema.Type,
  ) {
    const { nodeProducers } = serviceChainDbConfig.schema;
    const row = db
      .select()
      .from(nodeProducers)
      .where(eq(nodeProducers.nodeId, command.nodeId))
      .get();
    const saved =
      row === undefined
        ? undefined
        : yield* serviceChainDbConfig.tables.nodeProducers.decodeRow(row);
    if (saved === undefined && env.ZEROSPIN_LOCAL_DEVELOPMENT === 'true') {
      return yield* makeZerospinError('node-producer-not-registered');
    }
    if (
      saved !== undefined &&
      (saved.serviceVersion !== command.serviceVersion ||
        saved.sessionName !== command.sessionName ||
        saved.actorName !== command.actorName ||
        saved.actorVersion !== command.actorVersion ||
        !isEqual(saved.claims.identity, command.claims.identity))
    ) {
      return yield* makeZerospinError('node-admission-identity-mismatch');
    }
    return saved;
  },
);

/** Advance the verified Node binding in the same transaction as its new command. */
export const advanceServiceNodePushIndex = Effect.fn(
  'advanceServiceNodePushIndex',
)(function* (
  tx: ITx<typeof serviceChainDbConfig>,
  command: typeof ServiceNodePushSchema.Type,
  id: string,
) {
  const { nodeProducers } = serviceChainDbConfig.schema;
  const producer = yield* serviceChainDbConfig.tables.nodeProducers.encodeRow({
    nodeId: command.nodeId,
    lastPushIndex: command.pushIndex,
    lastCommandId: id,
    serviceVersion: command.serviceVersion,
    sessionName: command.sessionName,
    actorName: command.actorName,
    actorVersion: command.actorVersion,
    claims: command.claims,
  });
  tx.insert(nodeProducers)
    .values(producer)
    .onConflictDoUpdate({
      target: nodeProducers.nodeId,
      set: { lastPushIndex: command.pushIndex, lastCommandId: id },
    })
    .run();
});

export function readLocalServicePush(
  db: Pick<ITx<typeof serviceChainDbConfig>, 'select'>,
  command: typeof ServiceNodePushSchema.Type,
) {
  const { commands } = serviceChainDbConfig.schema;
  const row = db
    .select()
    .from(commands)
    .where(
      and(
        eq(commands.nodeId, command.nodeId),
        eq(commands.pushIndex, command.pushIndex),
      ),
    )
    .get();
  return row && readServiceCommandOccurrence(row, command);
}
