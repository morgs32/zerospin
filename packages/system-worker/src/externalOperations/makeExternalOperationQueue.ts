import type { IExternalOutcome } from '@zerospin/core/contracts/ExternalOutcomeSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { decodeSync } from '@zerospin/shapes';
import { asc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type { AnySQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import * as Effect from 'effect/Effect';
import * as References from 'effect/References';
import type * as Schema from 'effect/Schema';

import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';

interface IPendingOperation {
  readonly externalCommandId: string;
  readonly externalOutcome: IExternalOutcome | null;
  readonly attemptDeadline: number | null;
  readonly foreground: boolean;
}

/** A foreground call owns its reservation until expiry. Only an alarm reserves recovery attempts. */
export function makeExternalOperationQueue<
  OPERATION extends IPendingOperation,
  CHILD,
  E,
  R,
>(props: {
  db: IDb;
  outboxTable: SQLiteTable & {
    externalCommandId: AnySQLiteColumn;
    attemptDeadline: AnySQLiteColumn;
    timeoutMs: AnySQLiteColumn;
    externalOutcome: AnySQLiteColumn;
  };
  operationCodec: Schema.Codec<OPERATION, unknown>;
  recordExternalOutcomeAndAdmitCommand(
    operation: OPERATION,
    observation: IExternalOutcome,
    foreground: boolean,
  ): Effect.Effect<CHILD | undefined, E, R>;
  recoveryRegistry: IRecoveryRegistry;
  request(
    operation: OPERATION,
    deadline: number,
  ): Effect.Effect<IExternalOutcome, E, R>;
}) {
  const { db, outboxTable, recoveryRegistry } = props;
  const reconcileRecovery = Effect.fn(
    'externalOperationQueue.reconcileRecovery',
  )(() =>
    Effect.suspend(() =>
      db
        .select({ pending: sql`1` })
        .from(outboxTable)
        .limit(1)
        .get()
        ? recoveryRegistry.hold('externalOperationQueue')
        : recoveryRegistry.release('externalOperationQueue'),
    ),
  );
  const decode = (row: unknown) =>
    decodeSync(props.operationCodec, row).pipe(
      mapParseError({
        code: 'external-operation-row-invalid',
        prefix: 'Invalid external operation row',
      }),
    );
  const settle = Effect.fn('externalOperationQueue.settle')(function* (
    operation: OPERATION,
    foreground: boolean,
  ) {
    let observation = operation.externalOutcome;
    if (observation === null) {
      if (operation.attemptDeadline === null) {
        return yield* makeZerospinError('external-attempt-deadline-missing');
      }
      observation = yield* props.request(operation, operation.attemptDeadline);
    }
    return yield* props.recordExternalOutcomeAndAdmitCommand(
      operation,
      observation,
      foreground,
    );
  });
  const recover = Effect.fn('externalOperationQueue.recover')(function* () {
    yield* reconcileRecovery();
    const now = Date.now();
    const eligible = db
      .select({ id: outboxTable.externalCommandId })
      .from(outboxTable)
      .where(
        or(
          isNull(outboxTable.attemptDeadline),
          lte(outboxTable.attemptDeadline, now),
        ),
      )
      .orderBy(
        asc(outboxTable.attemptDeadline),
        asc(outboxTable.externalCommandId),
      )
      .limit(8);
    // Claim and re-read together. A late foreground caller cannot use a recovery reservation.
    // An observed row is due now. Moving its sort position lets other admissions run after a failure.
    const batch = db
      .update(outboxTable)
      .set({
        foreground: false,
        attemptDeadline: sql`CASE WHEN ${outboxTable.externalOutcome} IS NULL THEN ${now} + ${outboxTable.timeoutMs} ELSE ${now} END`,
      })
      .where(inArray(outboxTable.externalCommandId, eligible))
      .returning()
      .all();
    const exits = yield* Effect.forEach(
      batch,
      row =>
        Effect.gen(function* () {
          const operation = yield* decode(row);
          yield* settle(operation, false);
        }).pipe(Effect.exit),
      { concurrency: 'unbounded' },
    );
    for (const exit of exits) {
      if (exit._tag === 'Failure') return yield* Effect.failCause(exit.cause);
    }
  });
  recoveryRegistry.register(
    'externalOperationQueue',
    recover().pipe(Effect.ensuring(reconcileRecovery())),
  );
  const runForeground = Effect.fn('externalOperationQueue.runForeground')(
    function* (id: string) {
      const row = db
        .select()
        .from(outboxTable)
        .where(eq(outboxTable.externalCommandId, id))
        .get();
      if (!row) return;
      const operation = yield* decode(row);
      if (
        !operation.foreground ||
        operation.attemptDeadline === null ||
        operation.attemptDeadline <= Date.now()
      ) {
        return yield* makeZerospinError('external-foreground-attempt-expired');
      }
      return yield* settle(operation, true);
    },
  );
  return {
    reconcileRecovery: () =>
      reconcileRecovery().pipe(
        Effect.provideService(References.PreventSchedulerYield, true),
      ),
    runForeground,
  };
}
