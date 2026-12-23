import {
  CommandOutcomeSchema,
  type ICommandOutcome,
} from '@zerospin/core/contracts/CommandOutcomeSchema';
import type { FailedContinuationPayloadSchema } from '@zerospin/core/contracts/ContinuationPayloadSchema';
import type { IRecordedCommand } from '@zerospin/core/contracts/RecordedCommandSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import type { IAnyError, IZerospinErrorJson } from '@zerospin/error';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { AnySQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { makeDeliveryAttempts } from '../makeRecoveryRegistry/makeDeliveryAttempts.js';
import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';

import type { IRecordedCommandOutcome } from './admitRecordedCommand.js';

export type ICommandDelivery = {
  sourceIndex: number;
  operationIndex: number;
  command: IRecordedCommand;
  continuationFailure?: typeof FailedContinuationPayloadSchema.Type;
  destinationOutcome: ICommandOutcome | null;
};

const outcomeJson = Schema.fromJsonString(CommandOutcomeSchema);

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
 * 2. Persist a destination result or consume a terminal refusal.
 * 3. Release the destination after recording the result.
 * 4. Resume pending work on each recovery pass.
 */
export function makeCommandDeliveryQueue<INDEX extends string, R>(props: {
  background(effect: Effect.Effect<void, unknown, R>): void;
  db: IDb;
  source: { systemId: string } & (
    | { aggregateId: string; aggregateName: string }
    | { serviceName: string }
  );
  commitWithRecovery: IRecoveryRegistry['commitWithRecovery'];
  outboxTable: SQLiteTable &
    Record<INDEX | 'operationIndex', AnySQLiteColumn<{ data: number }>> & {
      destinationOutcome: AnySQLiteColumn<{ data: string | null }>;
    };
  indexColumnName: INDEX;
  readPending(): readonly ICommandDelivery[];
  admit(
    delivery: ICommandDelivery,
  ): Effect.Effect<IRecordedCommandOutcome, IAnyError | IZerospinErrorJson>;
  acknowledge(
    delivery: ICommandDelivery,
    outcome: ICommandOutcome,
  ): Effect.Effect<void, unknown, R>;
}) {
  const {
    commitWithRecovery,
    db,
    source,
    outboxTable,
    indexColumnName,
    readPending,
    admit,
    acknowledge,
    background,
  } = props;

  // 1 — Releases of one destination share a producer checkpoint. A child
  // admission failure must pause only its own source operation.
  const admitDestination = makeDeliveryAttempts<string>();
  const continueOperation = makeDeliveryAttempts<string>();
  const destinationOutcome = outboxTable.destinationOutcome;
  const position = (delivery: ICommandDelivery) =>
    and(
      eq(outboxTable[indexColumnName], delivery.sourceIndex),
      eq(outboxTable.operationIndex, delivery.operationIndex),
    );

  // 2 — Uncertain transport leaves the row pending. A definite admission
  // refusal has no evaluated result for a continuation to consume.
  const settle = Effect.fn('commandOperationOutbox.settle')(function* (
    delivery: ICommandDelivery,
  ) {
    const result = yield* admit(delivery);
    const where = position(delivery);
    const unresolved = and(where, isNull(destinationOutcome));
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
      db.delete(outboxTable).where(unresolved).run();
      return;
    }

    const encoded = Schema.encodeSync(outcomeJson)(result.outcome);
    yield* Effect.sync(() => {
      db.run(sql`UPDATE ${outboxTable}
        SET ${sql.identifier(destinationOutcome.name)} = ${encoded}
        WHERE ${unresolved}`);
    }).pipe(commitWithRecovery);
  });

  const resumeContinuation = (delivery: ICommandDelivery) => {
    if (delivery.destinationOutcome === null) return;
    const attempt = continueOperation(
      JSON.stringify([delivery.sourceIndex, delivery.operationIndex]),
      acknowledge(delivery, delivery.destinationOutcome),
    );
    if (attempt) background(attempt);
  };

  // 3 — The next admission can overwrite the only recoverable assignment.
  // Reload the saved outcome before resuming its continuation.
  const deliver = Effect.fn('commandOperationOutbox.deliver')(function* (
    destination: string,
    first: ICommandDelivery,
  ) {
    let current: ICommandDelivery | undefined = first;
    while (current) {
      const { sourceIndex, operationIndex } = current;
      yield* settle(current);
      const pending = readPending();
      const saved = pending.find(
        row =>
          row.sourceIndex === sourceIndex &&
          row.operationIndex === operationIndex,
      );
      if (saved) resumeContinuation(saved);
      current = pending.find(
        row =>
          row.destinationOutcome === null &&
          destinationChain(row.command) === destination,
      );
    }
  });

  // 4 — A saved outcome bypasses destination admission, even if the source
  // restarted while mapping or appending its child.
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
