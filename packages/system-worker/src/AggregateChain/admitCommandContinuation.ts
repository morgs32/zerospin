import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { and, eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import { isEqual } from 'es-toolkit';

import type { IPreparedContinuation } from '../commandOperations/prepareCommandContinuation.js';
import { restoreSettlementRow } from '../commandOperations/settlementStorage.js';
import { validateContinuationParent } from '../commandProvenance.js';
import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';

import { aggregateChainDbConfig } from './aggregateChainDbConfig.js';
import { appendAggregateCommand } from './appendAggregateCommand.js';

const table = aggregateChainDbConfig.tables.commandOperationOutbox;
type IDelivery = Omit<
  Effect.Success<
    ReturnType<typeof restoreSettlementRow<typeof table.codec.Type>>
  >,
  'aggregateIndex'
> & {
  sourceIndex: number;
};

/** Read the pending operation and verify the original parent before using it as evidence. */
export const readPendingCommandDelivery = Effect.fn(
  'AggregateChain.readPendingCommandDelivery',
)(function* (props: {
  db: Pick<IDb<typeof aggregateChainDbConfig>, 'select'>;
  position: { sourceIndex: number; operationIndex: number };
}) {
  const { db, position } = props;
  const { sourceIndex, operationIndex } = position;
  const { commandOperationOutbox, commands, commandProgress } =
    aggregateChainDbConfig.schema;
  const pending = db
    .select()
    .from(commandOperationOutbox)
    .where(
      and(
        eq(commandOperationOutbox.aggregateIndex, sourceIndex),
        eq(commandOperationOutbox.operationIndex, operationIndex),
      ),
    )
    .get();
  if (pending === undefined) return;

  // Compaction may remove the parent. The outbox was committed with its exact
  // evaluation and must still match the settlement used to prepare the child.
  const parent = db
    .select({
      id: commands.id,
      commandName: commands.commandName,
      version: commands.aggregateVersion,
      disposition: commands.disposition,
      result: commands.result,
      finalizedAt: commands.finalizedAt,
    })
    .from(commands)
    .where(eq(commands.aggregateIndex, sourceIndex))
    .get();
  const observed = yield* table.decodeRow(pending).pipe(
    Effect.flatMap(restoreSettlementRow),
    mapParseError({
      code: 'command-continuation-unregistered',
      prefix: 'Invalid recorded command delivery',
    }),
  );
  yield* validateContinuationParent({
    parent,
    parentCommandId: pending.parentCommandId,
    sourceIndex,
    version: pending.aggregateVersion,
    declaration: observed.command.continuation?.declaration,
    compactedThroughIndex:
      parent === undefined
        ? (db.select().from(commandProgress).get()?.compactedThroughIndex ?? 0)
        : 0,
    code: 'command-continuation-unregistered',
  });
  return { pending, observed };
});

/** The outbox owns the exact operation even after the parent is compacted. */
export const readVerifiedCommandDelivery = Effect.fn(
  'AggregateChain.readVerifiedCommandDelivery',
)(function* (props: {
  db: Pick<IDb<typeof aggregateChainDbConfig>, 'select'>;
  delivery: IDelivery;
}) {
  const { db, delivery } = props;
  const { sourceIndex, ...expected } = delivery;
  const record = yield* readPendingCommandDelivery({ db, position: delivery });
  if (!record) return;
  if (!isEqual(record.observed, { ...expected, aggregateIndex: sourceIndex })) {
    return yield* makeZerospinError('command-continuation-unregistered');
  }
  return record.pending;
});

const admitCommandContinuationTx = makeTx(
  'AggregateChain.admitCommandContinuation',
)(function* (
  tx: ITx<typeof aggregateChainDbConfig>,
  props: {
    delivery: IDelivery;
    continuation: IPreparedContinuation;
    key: { aggregateId: string; aggregateName: string };
  },
) {
  const { delivery, continuation, key } = props;
  const pending = yield* readVerifiedCommandDelivery({ db: tx, delivery });
  if (pending === undefined) return;
  if (continuation !== null) {
    yield* appendAggregateCommand(tx, {
      ...key,
      aggregateVersion: pending.aggregateVersion,
      ...continuation,
    });
  }
  const { commandOperationOutbox } = aggregateChainDbConfig.schema;
  tx.delete(commandOperationOutbox)
    .where(
      and(
        eq(commandOperationOutbox.aggregateIndex, delivery.sourceIndex),
        eq(commandOperationOutbox.operationIndex, delivery.operationIndex),
      ),
    )
    .run();
});

/** Consume the saved settlement only in the commit that admits its child. */
export const admitCommandContinuation = Effect.fn(
  'AggregateChain.admitCommandContinuation',
)(function* (
  db: IDb<typeof aggregateChainDbConfig>,
  props: {
    delivery: IDelivery;
    key: { aggregateId: string; aggregateName: string };
    continuation: IPreparedContinuation;
    commitWithRecovery: IRecoveryRegistry['commitWithRecovery'];
  },
) {
  const { delivery, key, continuation, commitWithRecovery } = props;
  yield* admitCommandContinuationTx(db, { delivery, key, continuation }).pipe(
    commitWithRecovery,
  );
});
