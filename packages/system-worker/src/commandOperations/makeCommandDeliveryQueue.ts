import type { ICommandSettlement } from '@zerospin/core/contracts/buildCommandContinuation';
import type { ContinuationReferenceSchema } from '@zerospin/core/contracts/ContractOperationsSchema';
import type { IRecordedCommand } from '@zerospin/core/contracts/RecordedCommandSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import type { IAnyError, IZerospinErrorJson } from '@zerospin/error';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { AnySQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import * as Effect from 'effect/Effect';
import { isEqual } from 'es-toolkit';

import { makeDeliveryAttempts } from '../makeRecoveryRegistry/makeDeliveryAttempts.js';
import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';

import type { IRecordedCommandOutcome } from './admitRecordedCommand.js';
import {
  prepareCommandContinuation,
  verifyCommandDeliveryOperation,
  type IPreparedContinuation,
} from './prepareCommandContinuation.js';
import { encodeSettlementColumns } from './settlementStorage.js';

export type ICommandDelivery = {
  sourceIndex: number;
  operationIndex: number;
  command: IRecordedCommand;
  continuation: typeof ContinuationReferenceSchema.Type | null;
  destinationOutcome: ICommandSettlement | null;
};

function destinationChain(recorded: IRecordedCommand) {
  return recorded.type === 'service'
    ? JSON.stringify([recorded.command.serviceName])
    : JSON.stringify([
        recorded.command.aggregateName,
        recorded.command.aggregateId,
      ]);
}

/**
 * The source Chain orders recorded commands by destination until it has
 * saved each result. Continuations can then progress independently.
 *
 * 1. Separate destination and continuation attempts.
 * 2. Validate the frozen operation and typed outcome before saving either result.
 * 3. Release the destination after recording the result.
 * 4. Resume pending work on each recovery pass.
 */
export function makeCommandDeliveryQueue<
  INDEX extends string,
  DELIVERY extends ICommandDelivery,
  R,
>(props: {
  background(effect: Effect.Effect<void, unknown, R>): void;
  db: IDb;
  source: { systemId: string } & (
    | { aggregateId: string; aggregateName: string }
    | { serviceName: string }
  );
  commitWithRecovery: IRecoveryRegistry['commitWithRecovery'];
  outboxTable: SQLiteTable &
    Record<INDEX | 'operationIndex', AnySQLiteColumn<{ data: number }>> & {
      admissionRefused: AnySQLiteColumn<{ data: number }>;
      disposition: AnySQLiteColumn<{ data: string | null }>;
      result: AnySQLiteColumn<{ data: string | null }>;
      finalizedAt: AnySQLiteColumn<{ data: number | null }>;
    };
  indexColumnName: INDEX;
  readPending(): readonly DELIVERY[];
  verify(
    db: Pick<IDb, 'select'>,
    delivery: DELIVERY,
  ): Effect.Effect<boolean, IAnyError | IZerospinErrorJson>;
  admit(
    delivery: DELIVERY,
  ): Effect.Effect<IRecordedCommandOutcome, IAnyError | IZerospinErrorJson>;
  emittingRelease(delivery: DELIVERY): IOwnerRelease;
  acknowledge(
    delivery: DELIVERY,
    continuation: IPreparedContinuation,
  ): Effect.Effect<void, unknown, R>;
}) {
  const {
    commitWithRecovery,
    db,
    source,
    outboxTable,
    indexColumnName,
    readPending,
    verify,
    admit,
    emittingRelease,
    acknowledge,
    background,
  } = props;

  // 1 — Releases of one destination share a producer checkpoint. A child
  // admission failure must pause only its own source operation.
  const admitDestination = makeDeliveryAttempts<string>();
  const continueOperation = makeDeliveryAttempts<string>();
  const position = (delivery: ICommandDelivery) =>
    and(
      eq(outboxTable[indexColumnName], delivery.sourceIndex),
      eq(outboxTable.operationIndex, delivery.operationIndex),
    );
  const saveSettlement = makeTx('commandOperationOutbox.saveSettlement')(
    function* (tx: ITx, delivery: DELIVERY, outcome: ICommandSettlement) {
      if (!(yield* verify(tx, delivery))) return;
      const unresolved = and(
        position(delivery),
        eq(outboxTable.admissionRefused, 0),
        isNull(outboxTable.disposition),
        isNull(outboxTable.result),
        isNull(outboxTable.finalizedAt),
      );
      const columns = encodeSettlementColumns(outcome);
      tx.run(sql`UPDATE ${outboxTable}
        SET ${sql.identifier(outboxTable.admissionRefused.name)} = ${columns.admissionRefused},
            ${sql.identifier(outboxTable.disposition.name)} = ${columns.disposition},
            ${sql.identifier(outboxTable.result.name)} = ${columns.result},
            ${sql.identifier(outboxTable.finalizedAt.name)} = ${columns.finalizedAt}
        WHERE ${unresolved}`);
    },
  );

  // 2 — Keep refusal diagnostics in telemetry and persist just the private tag.
  const settle = Effect.fn('commandOperationOutbox.settle')(function* (
    delivery: DELIVERY,
  ) {
    const release = emittingRelease(delivery);
    yield* verifyCommandDeliveryOperation({ release, delivery });
    if (!(yield* verify(db, delivery))) return;
    const result = yield* admit(delivery);
    if ('admissionFailure' in result) {
      const recorded = delivery.command;
      const destination =
        recorded.type === 'aggregate'
          ? {
              aggregateId: recorded.command.aggregateId,
              aggregateName: recorded.command.aggregateName,
              aggregateVersion: recorded.command.aggregateVersion,
            }
          : {
              serviceName: recorded.command.serviceName,
              serviceVersion: recorded.command.serviceVersion,
            };
      yield* Effect.logError('command-operation-admission-refused').pipe(
        Effect.annotateLogs({
          source,
          sourceIndex: delivery.sourceIndex,
          operationIndex: delivery.operationIndex,
          destination,
          destinationCommandName: recorded.command.commandName,
          destinationContractVersion: recorded.command.contractVersion,
          refusalCode: result.admissionFailure.code,
        }),
      );
    }

    // A mismatched result must leave the last assignment recoverable.
    const destinationOutcome: ICommandSettlement =
      'admissionFailure' in result
        ? { _tag: 'AdmissionRefused' }
        : result.outcome;
    const settled = { ...delivery, destinationOutcome };
    const continuation = yield* prepareCommandContinuation({
      release,
      delivery: settled,
      destinationIndex:
        'destinationIndex' in result ? result.destinationIndex : undefined,
    });
    yield* saveSettlement(db, delivery, destinationOutcome).pipe(
      commitWithRecovery,
    );
    return { settled, continuation };
  });

  const resumeContinuation = (
    delivery: DELIVERY,
    prepared?: IPreparedContinuation,
  ) => {
    if (delivery.destinationOutcome === null) return;
    const attempt = continueOperation(
      JSON.stringify([delivery.sourceIndex, delivery.operationIndex]),
      Effect.gen(function* () {
        if (!(yield* verify(db, delivery))) return;
        let continuation = prepared;
        if (continuation === undefined) {
          const release = emittingRelease(delivery);
          yield* verifyCommandDeliveryOperation({ release, delivery });
          continuation =
            delivery.continuation === null
              ? null
              : yield* prepareCommandContinuation({ release, delivery });
        }
        yield* acknowledge(delivery, continuation);
      }),
    );
    if (attempt) background(attempt);
  };

  // 3 — The next admission can overwrite the only recoverable assignment.
  // Reload the saved settlement before resuming its continuation.
  const deliver = Effect.fn('commandOperationOutbox.deliver')(function* (
    destination: string,
    first: DELIVERY,
  ) {
    let current: DELIVERY | undefined = first;
    while (current) {
      const { sourceIndex, operationIndex } = current;
      const result = yield* settle(current);
      const pending = readPending();
      const saved = pending.find(
        row =>
          row.sourceIndex === sourceIndex &&
          row.operationIndex === operationIndex,
      );
      if (saved && result && isEqual(saved, result.settled)) {
        resumeContinuation(saved, result.continuation);
      }
      current = pending.find(
        row =>
          row.destinationOutcome === null &&
          destinationChain(row.command) === destination,
      );
    }
  });

  // 4 — A saved settlement bypasses destination admission, even if the source
  // restarted while appending its child.
  return {
    pending: () =>
      db
        .select({ index: outboxTable[indexColumnName] })
        .from(outboxTable)
        .limit(1)
        .get() !== undefined,
    deliver: Effect.sync(() => {
      // readPending orders by (sourceIndex, operationIndex). The first claim for a
      // destination keeps later operations behind it through uncertain replies.
      for (const delivery of readPending()) {
        if (delivery.destinationOutcome !== null) {
          resumeContinuation(delivery);
          continue;
        }
        const destination = destinationChain(delivery.command);
        const attempt = admitDestination(
          destination,
          deliver(destination, delivery),
        );
        if (attempt) background(attempt);
      }
    }),
  };
}
