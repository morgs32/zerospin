import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import type { IOutboxQueue } from '@zerospin/core/outbox/IOutboxQueue';
import type { IOutboxSubscriber } from '@zerospin/core/outbox/IOutboxSubscriber';
import {
  makeOutboxDelivery,
  type IOutboxDeliveryFailure,
} from '@zerospin/core/outbox/makeOutboxDelivery';
import {
  encodeError,
  ensureZerospinError,
  PublicFailureSchema,
  type IAnyError,
} from '@zerospin/error';
import type { RpcTarget } from 'cloudflare:workers';
import {
  and,
  asc,
  getTableColumns,
  inArray,
  isNotNull,
  lte,
  type InferSelectModel,
  type SQL,
} from 'drizzle-orm';
import type { AnySQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import * as Effect from 'effect/Effect';
import type * as ManagedRuntime from 'effect/ManagedRuntime';
import * as Schema from 'effect/Schema';

import { makeDeliveryDrain } from '../makeRecoveryRegistry/makeDeliveryDrain.js';
import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import type { IWorkerInvocationRunner } from '../runWorkerInvocation/runWorkerInvocation.js';

export type IOutboxQueueRuntime<R = never, INITIALIZATION_ERROR = unknown> = {
  RpcTarget: typeof RpcTarget;
  managedRuntime: ManagedRuntime.ManagedRuntime<
    NoInfer<R>,
    INITIALIZATION_ERROR
  >;
  runInvocation: IWorkerInvocationRunner;
  background?: (promise: Promise<unknown>) => void;
};

export type IWorkerOutboxQueue<
  NAME extends string,
  ROW,
  RECEIPT,
  E,
  R = never,
> = RpcTarget & IOutboxQueue<NAME, ROW, RECEIPT, E, R>;

/**
 * A Repo outbox sends pending rows through makeOutboxDelivery. Its storage
 * policy determines what durable acknowledgement means for this queue.
 *
 * 1. Bind the pending row selection.
 * 2. Choose the acknowledgement transaction.
 * 3. Share recovery and explicit progress.
 */
export const makeOutboxQueue = <
  NAME extends string,
  INDEX extends string,
  TABLE extends SQLiteTable &
    Record<INDEX, AnySQLiteColumn<{ data: number; notNull: boolean }>>,
  ROW,
  RECEIPT,
  PREPARE_ERROR = never,
  SUBSCRIBER_ERROR = never,
  RECEIVE_ERROR = never,
  R = never,
  INITIALIZATION_ERROR = unknown,
>(
  props: IOutboxQueueRuntime<Exclude<R, never>, INITIALIZATION_ERROR> & {
    name: NAME;
    pageSize?: number;
    where?: SQL;
    db: IDb;
    outboxTable: TABLE;
    indexColumnName: INDEX;
    recoveryRegistry: IRecoveryRegistry;
    subscriber(
      rows: readonly ROW[],
    ): Effect.Effect<
      IOutboxSubscriber<IOutboxQueue<NAME, ROW, RECEIPT>, RECEIVE_ERROR>,
      SUBSCRIBER_ERROR,
      R
    >;
  } & (
      | {
          storage?: undefined;
          prepare(
            rows: readonly InferSelectModel<TABLE>[],
          ): Effect.Effect<readonly ROW[], PREPARE_ERROR, R>;
          acknowledge?(
            tx: ITx,
            rows: readonly InferSelectModel<TABLE>[],
            receipt: RECEIPT,
          ): void;
        }
      | {
          storage: {
            hasPending(throughIndex?: number): boolean;
            readPage(
              throughIndex?: number,
            ): readonly { row: ROW; index: number }[];
            recordFailure?(indices: readonly number[], failure: string): void;
            acknowledge(indices: readonly number[], receipt: RECEIPT): void;
          };
          prepare?: never;
          acknowledge?: never;
        }
    ),
): IWorkerOutboxQueue<
  NAME,
  ROW,
  RECEIPT,
  IOutboxDeliveryFailure<
    PREPARE_ERROR,
    SUBSCRIBER_ERROR,
    RECEIVE_ERROR,
    IAnyError
  >,
  R
> => {
  const acknowledge = props.acknowledge?.bind(props);
  const {
    name,
    RpcTarget,
    managedRuntime,
    runInvocation,
    background,
    db,
    outboxTable,
    recoveryRegistry,
    indexColumnName,
    pageSize = 64,
    where,
    subscriber,
    storage: suppliedStorage,
    prepare,
  } = props;
  if (!Number.isSafeInteger(pageSize) || pageSize < 1) {
    throw new Error('Invalid outbox page size');
  }
  const indexColumn = outboxTable[indexColumnName];
  const pageWhere = (indices: readonly number[]) =>
    and(where, inArray(indexColumn, [...indices]));
  const shared = {
    name,
    subscriber,
    release: (
      subscriber: IOutboxSubscriber<
        IOutboxQueue<NAME, ROW, RECEIPT>,
        RECEIVE_ERROR
      >,
    ) => {
      if (Symbol.dispose in subscriber) {
        const dispose = subscriber[Symbol.dispose];
        if (typeof dispose === 'function') {
          dispose.call(subscriber);
        }
      }
    },
  };
  const recordFailure = (
    write: (indices: readonly number[], encoded: string) => void,
    indices: readonly number[],
    failure: unknown,
  ) =>
    Effect.gen(function* () {
      const publicFailure =
        typeof failure === 'object' &&
        failure !== null &&
        (Object.getPrototypeOf(failure) === Object.prototype ||
          Object.getPrototypeOf(failure) === null) &&
        Schema.is(PublicFailureSchema)(failure)
          ? failure
          : yield* encodeError(failure);
      const encoded = Schema.encodeSync(
        Schema.fromJsonString(PublicFailureSchema),
      )(publicFailure);
      yield* Effect.try({
        try: () => write(indices, encoded),
        catch: error =>
          ensureZerospinError({
            code: 'outbox-diagnostic-write-failed',
            error,
          }),
      });
    });

  // 1 — An explicit wait may cover only part of the backlog. The pending
  // check and page reader must agree on the inclusive upper bound.
  const pending = (throughIndex?: number) =>
    suppliedStorage === undefined
      ? db
          .select({ index: indexColumn })
          .from(outboxTable)
          .where(
            and(
              where,
              isNotNull(indexColumn),
              throughIndex === undefined
                ? undefined
                : lte(indexColumn, throughIndex),
            ),
          )
          .limit(1)
          .get() !== undefined
      : suppliedStorage.hasPending(throughIndex);

  // 2 — Dedicated delivery rows can be deleted after receipt. A Chain
  // uses supplied storage to retain the original outcome instead.
  const makeDelivery = (acknowledged: () => void) => {
    if (suppliedStorage === undefined) {
      return makeOutboxDelivery({
        ...shared,
        readPage: (throughIndex?: number) =>
          db
            .select({ row: getTableColumns(outboxTable), index: indexColumn })
            .from(outboxTable)
            .where(
              and(
                where,
                isNotNull(indexColumn),
                throughIndex === undefined
                  ? undefined
                  : lte(indexColumn, throughIndex),
              ),
            )
            .orderBy(asc(indexColumn))
            .limit(pageSize)
            .all(),
        hasPending: pending,
        prepare,
        acknowledge: (page, receipt: RECEIPT) =>
          Effect.try({
            try: () => {
              db.transaction(tx => {
                tx.delete(outboxTable)
                  .where(pageWhere(page.map(entry => entry.index)))
                  .run();
                acknowledge?.(
                  tx,
                  page.map(entry => entry.row),
                  receipt,
                );
              });
            },
            catch: error =>
              ensureZerospinError({
                code: 'outbox-acknowledgement-failed',
                error,
              }),
          }).pipe(Effect.tap(Effect.sync(acknowledged))),
      });
    }
    const storage = suppliedStorage;
    const writeFailure = storage.recordFailure?.bind(storage);
    return makeOutboxDelivery({
      ...shared,
      readPage: (throughIndex?: number) => storage.readPage(throughIndex),
      hasPending: pending,
      prepare: rows => Effect.succeed(rows),
      ...(writeFailure === undefined
        ? {}
        : {
            recordFailure: (
              page: readonly { row: ROW; index: number }[],
              failure: unknown,
            ) =>
              recordFailure(
                writeFailure,
                page.map(entry => entry.index),
                failure,
              ),
          }),
      acknowledge: (page, receipt: RECEIPT) =>
        Effect.try({
          try: () =>
            storage.acknowledge(
              page.map(entry => entry.index),
              receipt,
            ),
          catch: error =>
            ensureZerospinError({
              code: 'outbox-acknowledgement-failed',
              error,
            }),
        }).pipe(
          recoveryRegistry.commitWithRecovery,
          Effect.tap(Effect.sync(acknowledged)),
        ),
    });
  };

  // 3 — Only a committed acknowledgement can release a prefix waiter.
  // The Repo retains ownership if the caller stops waiting.
  const drain = makeDeliveryDrain({
    name,
    recoveryRegistry,
    managedRuntime,
    runInvocation,
    pending,
    ...(background === undefined ? {} : { background }),
    deliver: (acknowledged, through) =>
      makeDelivery(acknowledged).drain(through),
  });
  class OutboxQueue extends RpcTarget {
    readonly name = name;
    declare readonly _outboxTypes?: { row: ROW; receipt: RECEIPT };
    readonly hasPending = () =>
      Effect.try({
        try: () => pending(),
        catch: error =>
          ensureZerospinError({ code: 'outbox-read-failed', error }),
      });
    readonly drain = drain;
  }
  return new OutboxQueue();
};
