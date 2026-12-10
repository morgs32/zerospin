import {
  isZerospinError,
  makeNodeClosedError,
  makeZerospinError,
} from '@zerospin/error';
import { DrizzleQueryError, sql } from 'drizzle-orm';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';

/** Only recognized SQLite write refusals are recoverable after the owner confirms rollback. */
export function nodeWriteRefusal(cause: unknown) {
  if (
    !(cause instanceof DrizzleQueryError) ||
    !/^(?:insert|update|delete|commit)\b/i.test(cause.query.trimStart())
  ) {
    return undefined;
  }
  const sqlite = cause.cause;
  if (
    !(sqlite instanceof Error) ||
    !('code' in sqlite) ||
    typeof sqlite.code !== 'number'
  ) {
    return undefined;
  }
  // ABORT, BUSY, LOCKED, READONLY, FULL and CONSTRAINT. Extended result codes share their low byte.
  if (![4, 5, 6, 8, 13, 19].includes(sqlite.code & 0xff)) return undefined;
  return makeZerospinError({
    code: 'node-persistence-failed',
    extra: { sqliteCode: sqlite.code },
  });
}

/** Admit complete local SQL programs and drain every admitted program before host close. */
export function makeNodeSqlGate(
  db: SqliteRemoteDatabase,
  persistenceFailure: (cause: unknown) => void,
) {
  let open = true;
  let serial: Promise<unknown> = Promise.resolve();
  return {
    get closed() {
      return !open;
    },
    assertOpen() {
      if (!open) throw makeNodeClosedError();
    },
    preventNewWork() {
      open = false;
    },
    drain() {
      return serial.then(() => undefined);
    },
    run<A>(work: () => Promise<A>): Promise<A> {
      if (!open) return Promise.reject(makeNodeClosedError());
      const result = serial.then(work).catch(cause => {
        if (!isZerospinError(cause)) persistenceFailure(cause);
        throw cause;
      });
      serial = result.catch(() => undefined);
      return result;
    },
    async transaction<A>(
      work: () => Promise<A>,
      recoverRolledBack?: (cause: unknown) => unknown,
    ): Promise<A> {
      await db.run(sql`BEGIN IMMEDIATE`);
      try {
        const result = await work();
        await db.run(sql`COMMIT`);
        return result;
      } catch (cause) {
        try {
          await db.run(sql`ROLLBACK`);
        } catch (rollbackFailure) {
          throw new AggregateError(
            [cause, rollbackFailure],
            'Node transaction and rollback failed',
          );
        }
        throw recoverRolledBack?.(cause) ?? cause;
      }
    },
  };
}
