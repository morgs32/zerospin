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

import { appendServiceCommand } from './appendServiceCommand.js';
import { serviceChainDbConfig } from './serviceChainDbConfig.js';

const table = serviceChainDbConfig.tables.commandOperationOutbox;
type IDelivery = Omit<
  Effect.Success<
    ReturnType<typeof restoreSettlementRow<typeof table.codec.Type>>
  >,
  'serviceIndex'
> & {
  sourceIndex: number;
};

/** Read the pending operation and verify the original parent before using it as evidence. */
export const readPendingCommandDelivery = Effect.fn(
  'ServiceChain.readPendingCommandDelivery',
)(function* (props: {
  db: Pick<IDb<typeof serviceChainDbConfig>, 'select'>;
  position: { sourceIndex: number; operationIndex: number };
}) {
  const { db, position } = props;
  const { sourceIndex, operationIndex } = position;
  const { commandOperationOutbox, commands, finalizedPosition } =
    serviceChainDbConfig.schema;
  const pending = db
    .select()
    .from(commandOperationOutbox)
    .where(
      and(
        eq(commandOperationOutbox.serviceIndex, sourceIndex),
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
      version: commands.serviceVersion,
      disposition: commands.disposition,
      result: commands.result,
      finalizedAt: commands.finalizedAt,
    })
    .from(commands)
    .where(eq(commands.serviceIndex, sourceIndex))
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
    version: pending.serviceVersion,
    declaration: observed.command.continuation?.declaration,
    compactedThroughIndex:
      parent === undefined
        ? (db.select().from(finalizedPosition).get()?.compactedThroughIndex ??
          0)
        : 0,
    code: 'command-continuation-unregistered',
  });
  return { pending, observed };
});

/** The outbox owns the exact operation even after the parent is compacted. */
export const readVerifiedCommandDelivery = Effect.fn(
  'ServiceChain.readVerifiedCommandDelivery',
)(function* (props: {
  db: Pick<IDb<typeof serviceChainDbConfig>, 'select'>;
  delivery: IDelivery;
}) {
  const { db, delivery } = props;
  const { sourceIndex, ...expected } = delivery;
  const record = yield* readPendingCommandDelivery({ db, position: delivery });
  if (!record) return;
  if (!isEqual(record.observed, { ...expected, serviceIndex: sourceIndex })) {
    return yield* makeZerospinError('command-continuation-unregistered');
  }
  return record.pending;
});

const admitCommandContinuationTx = makeTx(
  'ServiceChain.admitCommandContinuation',
)(function* (
  tx: ITx<typeof serviceChainDbConfig>,
  props: {
    delivery: IDelivery;
    continuation: IPreparedContinuation;
    key: { serviceName: string };
  },
) {
  const { delivery, continuation, key } = props;
  const pending = yield* readVerifiedCommandDelivery({ db: tx, delivery });
  if (pending === undefined) return;
  if (continuation !== null) {
    yield* appendServiceCommand(tx, {
      ...key,
      serviceVersion: pending.serviceVersion,
      ...continuation,
    });
  }
  const { commandOperationOutbox } = serviceChainDbConfig.schema;
  tx.delete(commandOperationOutbox)
    .where(
      and(
        eq(commandOperationOutbox.serviceIndex, delivery.sourceIndex),
        eq(commandOperationOutbox.operationIndex, delivery.operationIndex),
      ),
    )
    .run();
});

/** Consume the saved settlement only in the commit that admits its child. */
export const admitCommandContinuation = Effect.fn(
  'ServiceChain.admitCommandContinuation',
)(function* (
  db: IDb<typeof serviceChainDbConfig>,
  props: {
    delivery: IDelivery;
    key: { serviceName: string };
    continuation: IPreparedContinuation;
    commitWithRecovery: IRecoveryRegistry['commitWithRecovery'];
  },
) {
  const { delivery, key, continuation, commitWithRecovery } = props;
  yield* admitCommandContinuationTx(db, { delivery, key, continuation }).pipe(
    commitWithRecovery,
  );
});
