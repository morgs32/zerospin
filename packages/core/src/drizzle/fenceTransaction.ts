import * as Cause from 'effect/Cause';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';

import { RowChanges, transactionRows } from './rowChanges.ts';

const reportReadFailure = Symbol('reportReadFailure');
const storedReadFailure = Context.Service<true>(
  '@zerospin/core/StoredReadFailure',
);

export function isStoredReadFailure(reason: Cause.Die): boolean {
  return reason.annotations.has(storedReadFailure.key);
}

export function recordStoredReadFailure(db: object, cause: unknown): void {
  const report: unknown = Reflect.get(db, reportReadFailure);
  if (typeof report === 'function') report(cause);
}

/** Keep the original defect and report caught read failures to the transaction. */
export function readStoredRows<A>(db: object, read: () => A): Effect.Effect<A> {
  return Effect.suspend(() => {
    try {
      return Effect.succeed(read());
    } catch (cause) {
      recordStoredReadFailure(db, cause);
      return Effect.failCause(
        Cause.annotate(Cause.die(cause), Context.make(storedReadFailure, true)),
      );
    }
  });
}

const queryMethods = [
  'getSQL',
  'prepare',
  'prepareQuery',
  'findFirst',
  'findMany',
  'run',
  'get',
  'all',
  'sync',
  'execute',
  'exec',
  'step',
  'values',
  'set',
  'from',
  'where',
  'returning',
  'as',
];

/** Restrict transaction-owned query builders to the native SQL callback's lifetime. */
export function fenceTransaction<TX extends object>(
  transaction: TX,
  changes?: RowChanges,
) {
  let open = true;
  let failedRead: { cause: unknown } | undefined;
  const report = (cause: unknown) => {
    failedRead ??= { cause };
  };
  const proxies = new WeakMap<object, object>();
  const wrap = (value: unknown, queryRecord = false): unknown => {
    if (
      value === null ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      value instanceof Date
    ) {
      return value;
    }
    if (
      !queryRecord &&
      !queryMethods.some(name => typeof Reflect.get(value, name) === 'function')
    ) {
      return value;
    }
    const retained = proxies.get(value);
    if (retained !== undefined) return retained;
    const proxy = new Proxy(value, handler);
    proxies.set(value, proxy);
    return proxy;
  };
  const handler: ProxyHandler<object> = {
    get(source, key) {
      if (key === reportReadFailure) return report;
      if (key === transactionRows && changes) return changes;
      const member: unknown = Reflect.get(source, key, source);
      if (typeof member !== 'function') return wrap(member, key === 'query');
      return (...args: unknown[]) => {
        if (!open) throw new Error('transaction-handle-closed');
        if (key === 'transaction' && typeof args[0] === 'function') {
          const callback = args[0];
          if (changes) {
            // Durable SQLite nests transactionSync. Promote rows only on release.
            const child = new RowChanges();
            args[0] = (nested: object) => {
              const savepoint = fenceTransaction(nested, child);
              try {
                return Reflect.apply(callback, undefined, [savepoint.tx]);
              } finally {
                savepoint.close();
              }
            };
            const result = Reflect.apply(member, source, args);
            changes.merge(child);
            return wrap(result);
          }
          args[0] = (nested: unknown) =>
            Reflect.apply(callback, undefined, [wrap(nested)]);
        }
        return wrap(Reflect.apply(member, source, args));
      };
    },
  };
  const tx = new Proxy<TX>(transaction, handler);
  proxies.set(transaction, tx);
  return {
    tx,
    verifyReads() {
      // oxlint-disable-next-line eslint/no-throw-literal -- Rethrow the first read failure outside authored code.
      if (failedRead) throw failedRead.cause;
    },
    close() {
      open = false;
    },
  };
}
