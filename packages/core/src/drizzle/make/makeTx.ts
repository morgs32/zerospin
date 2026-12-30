import {
  makeZerospinError,
  prettyUnknownFailure,
  type IZerospinError,
} from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import { runSynchronousExit } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

import { fenceTransaction } from '../fenceTransaction.ts';
import { makeRowObservation } from '../rowChanges.ts';
import type { IDb, IDbConfig, ITx } from '../types.ts';

let inTxAlready = false;

/**
 * makeTx runs an Effect inside the database's synchronous transaction. The database
 * must see a throw to roll back even when the program reports failure through an
 * Exit.
 *
 * 1. Capture the caller's Effect context.
 * 2. Fence the transaction and run the program.
 * 3. Roll back failures and publish committed changes.
 * 4. Return the result to the caller.
 */
export function makeTx<SQL_ERROR extends IZerospinError = never>(
  name: string,
  mapTransactionError?: (error: unknown) => SQL_ERROR,
) {
  return function <
    CONFIG extends IDbConfig,
    ARGS extends unknown[],
    SUCCESS,
    YIELD extends Effect.Effect<unknown, unknown, unknown>,
  >(
    program: ((
      tx: ITx<CONFIG>,
      ...args: ARGS
    ) => Generator<YIELD, SUCCESS, unknown>) &
      ([Extract<SUCCESS, PromiseLike<unknown>>] extends [never]
        ? unknown
        : never),
  ) {
    type ITransactionError =
      | ([YIELD] extends [never]
          ? never
          : [YIELD] extends [Effect.Effect<unknown, infer E, unknown>]
            ? E
            : never)
      | SQL_ERROR
      | IZerospinError<'drizzle-transaction-failed'>;
    type ITransactionServices = [YIELD] extends [never]
      ? never
      : [YIELD] extends [Effect.Effect<unknown, unknown, infer R>]
        ? R
        : never;
    return makeFn(name)((db: IDb<CONFIG>, ...args: ARGS) => {
      const effect = Effect.gen(function* (): Effect.fn.Return<
        SUCCESS,
        ITransactionError,
        ITransactionServices
      > {

        // 1 — Run the generator with the same services even though SQLite calls it
        // synchronously.
        const body = (tx: ITx<CONFIG>) =>
          Effect.gen(() => program(tx, ...args));
        const context =
          yield* Effect.context<Effect.Services<ReturnType<typeof body>>>();
        const rollback = new Error('transaction-rollback');
        let captured:
          | Exit.Exit<SUCCESS, Effect.Error<ReturnType<typeof body>>>
          | undefined;
        const exit = yield* Effect.try({
          try: () => {

            // 2 — Nested work uses a savepoint. Closing the handle on suspension
            // prevents a resumed fiber from writing outside this transaction.
            if (inTxAlready) {
              throw new Error('nested-transaction-not-allowed');
            }
            try {
              const observer = makeRowObservation(db);
              const result = db.transaction(nativeTx => {
                const transaction = fenceTransaction(
                  nativeTx,
                  observer?.collect(nativeTx),
                );
                inTxAlready = true;
                try {
                  const exit = runSynchronousExit(
                    body(transaction.tx),
                    Effect.runSyncExitWith(context),
                    transaction.close,
                  );

                  transaction.verifyReads();
                  // 3 — Keep the full Exit across SQL rollback. Only a successful
                  // return from db.transaction reaches the row observers.
                  if (Exit.isFailure(exit)) {
                    transaction.close();
                    captured = exit;
                    throw rollback;
                  }
                  return exit;
                } finally {
                  // Committed observers may start a new transaction after SQL and
                  // capture cleanup; only the running transaction body is nested.
                  transaction.close();
                  inTxAlready = false;
                }
              });
              observer?.publish();
              return result;
            } catch (cause) {
              // Only the exact sentinel can turn a completed rollback into a result.
              if (cause === rollback && captured !== undefined) return captured;
              // oxlint-disable-next-line eslint/no-throw-literal -- Preserve the original transaction failure for Effect.try.
              throw cause;
            }
          },
          catch: error => {
            // Classify a driver error before formatting loses nested causes. Keep both
            // failures when SQLite failed to roll back a failed program.
            if (mapTransactionError && captured === undefined) {
              return mapTransactionError(error);
            }
            return makeZerospinError({
              code: 'drizzle-transaction-failed',
              message: `Failed to run database transaction: ${error}`,
              cause: prettyUnknownFailure({
                sqlFailure: error,
                executionCause:
                  captured && Exit.isFailure(captured)
                    ? captured.cause
                    : undefined,
              }),
            });
          },
        });

        // 4 — A database error has already failed Effect.try. A captured program
        // failure still owns its original Cause.
        if (Exit.isSuccess(exit)) return exit.value;
        // SQL rollback succeeded: propagate every execution reason unchanged.
        return yield* Effect.failCause(exit.cause);
      });
      return effect;
    });
  };
}

/** Evaluate against a disposable SQL transaction and propagate its complete failure Cause. */
export const rehearse = Effect.fn('rehearse')(function* <
  CONFIG extends IDbConfig,
  ERROR,
  SERVICES,
>(
  db: IDb<CONFIG>,
  program: (tx: ITx<CONFIG>) => Effect.Effect<unknown, ERROR, SERVICES>,
): Effect.fn.Return<
  void,
  ERROR | IZerospinError<'drizzle-transaction-failed'>,
  SERVICES
> {
  const context = yield* Effect.context<SERVICES>();
  const rollback = new Error('rehearsal-rollback');
  let captured: Exit.Exit<unknown, ERROR> | undefined;
  const exit = yield* Effect.try({
    try: () => {
      if (inTxAlready) throw new Error('nested-transaction-not-allowed');
      try {
        return db.transaction(nativeTx => {
          const transaction = fenceTransaction(nativeTx);
          inTxAlready = true;
          try {
            captured = runSynchronousExit(
              Effect.suspend(() => program(transaction.tx)),
              Effect.runSyncExitWith(context),
              transaction.close,
            );
            transaction.verifyReads();
            throw rollback;
          } finally {
            transaction.close();
            inTxAlready = false;
          }
        });
      } catch (cause) {
        if (cause === rollback && captured !== undefined) return captured;
        // oxlint-disable-next-line eslint/no-throw-literal -- Preserve the original transaction failure for Effect.try.
        throw cause;
      }
    },
    catch: error =>
      makeZerospinError({
        code: 'drizzle-transaction-failed',
        message: `Failed to rehearse database transaction: ${error}`,
        cause: prettyUnknownFailure({
          sqlFailure: error,
          executionCause:
            captured && Exit.isFailure(captured) ? captured.cause : undefined,
        }),
      }),
  });
  if (Exit.isFailure(exit)) return yield* Effect.failCause(exit.cause);
});
