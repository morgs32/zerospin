import type { AggregateNodePushSchema } from '@zerospin/core/contracts/CommandSchema';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { sameSessionIdentity } from '@zerospin/core/identity/sameSessionIdentity';
import { makeZerospinError } from '@zerospin/error';
import { env } from 'cloudflare:workers';
import { and, eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { aggregateChainDbConfig } from '../aggregateChainDbConfig.js';
import { readAdmittedAggregateCommand } from '../readAdmittedAggregateCommand.js';
import { readAggregateCommand } from '../readAggregateCommand.js';
import { readReplayPage } from '../readReplayPage.js';

/** Producer checkpoints survive removal of old command rows; they carry no outcome evidence. */
export const readAggregateNodeProducer = Effect.fn('readAggregateNodeProducer')(
  function* (props: {
    db: Pick<ITx<typeof aggregateChainDbConfig>, 'select'>;
    command: typeof AggregateNodePushSchema.Type;
  }) {
    const { db, command } = props;
    const { nodeProducers } = aggregateChainDbConfig.schema;
    const row = db
      .select()
      .from(nodeProducers)
      .where(eq(nodeProducers.nodeId, command.nodeId))
      .get();
    const saved =
      row === undefined
        ? undefined
        : yield* aggregateChainDbConfig.tables.nodeProducers.decodeRow(row);
    if (saved === undefined && env.ZEROSPIN_LOCAL_DEVELOPMENT === 'true') {
      return yield* makeZerospinError('node-producer-not-registered');
    }
    if (
      saved !== undefined &&
      (saved.aggregateVersion !== command.aggregateVersion ||
        saved.sessionName !== command.sessionName ||
        saved.actorName !== command.actorName ||
        saved.actorVersion !== command.actorVersion ||
        !sameSessionIdentity(saved.claims, command.claims))
    ) {
      return yield* makeZerospinError('node-admission-identity-mismatch');
    }
    return saved;
  },
);

/** Advance the durable position inside the append transaction. */
export const advanceAggregateNodePushIndex = Effect.fn(
  'advanceAggregateNodePushIndex',
)(function* (props: {
  tx: ITx<typeof aggregateChainDbConfig>;
  command: typeof AggregateNodePushSchema.Type;
  id: string;
}) {
  const { tx, command, id } = props;
  const { nodeProducers } = aggregateChainDbConfig.schema;
  const producer = yield* aggregateChainDbConfig.tables.nodeProducers.encodeRow(
    {
      nodeId: command.nodeId,
      lastPushIndex: command.pushIndex,
      lastCommandId: id,
      aggregateVersion: command.aggregateVersion,
      sessionName: command.sessionName,
      actorName: command.actorName,
      actorVersion: command.actorVersion,
      claims: command.claims,
    },
  );
  tx.insert(nodeProducers)
    .values(producer)
    .onConflictDoUpdate({
      target: nodeProducers.nodeId,
      set: { lastPushIndex: command.pushIndex, lastCommandId: id },
    })
    .run();
});

/** A page can repeat a push just appended by this transaction or another caller. */
export function readLocalNodePush(
  db: Pick<ITx<typeof aggregateChainDbConfig>, 'select'>,
  command: typeof AggregateNodePushSchema.Type,
) {
  const { commands } = aggregateChainDbConfig.schema;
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
  return row && readAdmittedAggregateCommand(row, command);
}

/*
 * Recover the admitted input before the append transaction. Older pushes
 * have no checkpoint ID, so page the published prefix by producer position.
 * For the latest push, strictly increasing Chain IDs allow a binary search.
 */
export const readAdmittedNodeCommand = Effect.fn(
  'AggregateChain.readAdmittedNodeCommand',
)(function* (props: {
  db: IDb;
  key: { systemId: string; aggregateName: string; aggregateId: string };
  command: typeof AggregateNodePushSchema.Type;
  producer: { lastPushIndex: number; lastCommandId: string | null };
}) {
  const { db, key, command, producer } = props;
  const local = readLocalNodePush(db, command);
  if (local) return local;
  const { commandProgress } = aggregateChainDbConfig.schema;
  const progress = db
    .select()
    .from(commandProgress)
    .where(eq(commandProgress.singleton, 1))
    .get();
  if (!progress) {
    return yield* makeZerospinError('aggregate-command-progress-missing');
  }
  const { pushIndex, nodeId } = command;
  const { compactedThroughIndex } = progress;
  if (pushIndex < producer.lastPushIndex) {
    // A Node cannot occupy an aggregateIndex below its pushIndex.
    let afterIndex = pushIndex - 1;
    while (afterIndex < compactedThroughIndex) {
      const { rows } = yield* readReplayPage(
        db,
        { afterIndex, maxIndex: compactedThroughIndex },
        key,
      );
      if (rows.length === 0) break;
      for (const { row, index } of rows) {
        if (
          row.kind === 'actor' &&
          row.origin === 'session' &&
          row.nodeId === nodeId &&
          row.pushIndex === pushIndex
        ) {
          return row;
        }
        afterIndex = index;
      }
    }
  } else {
    const id = producer.lastCommandId;
    if (id === null) {
      return yield* makeZerospinError('node-admission-checkpoint-invalid');
    }
    let start = pushIndex;
    let end = compactedThroughIndex;
    while (start <= end) {
      const aggregateIndex = start + Math.floor((end - start) / 2);
      const retained = yield* readAggregateCommand({ db, key, aggregateIndex });
      if (!retained) break;
      if (retained.id === id) return retained;
      if (retained.id < id) start = aggregateIndex + 1;
      else end = aggregateIndex - 1;
    }
  }
  return yield* makeZerospinError('aggregate-history-missing');
});
