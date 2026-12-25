import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import {
  makeZerospinError,
  mapParseError,
  type IErrorJson,
  type IZerospinError,
} from '@zerospin/error';
import { makeFn, type IRpcEnvelope } from '@zerospin/logger';
import type { RpcTarget } from 'cloudflare:workers';
import type { SQL } from 'drizzle-orm';
import type { AnySQLiteColumn } from 'drizzle-orm/sqlite-core';
import * as Effect from 'effect/Effect';
import type * as ManagedRuntime from 'effect/ManagedRuntime';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import { makeDeliveryDrain } from '../makeRecoveryRegistry/makeDeliveryDrain.js';
import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import type {
  IWorkerInvocationRunner,
  IWorkerRpcEncoder,
} from '../runWorkerInvocation/runWorkerInvocation.js';

import {
  makeFanoutQueueStorage,
  type IFanoutIdentity,
  type IFanoutIdentityColumns,
  type IFanoutSubscriber,
  type IFanoutSubscriberTable,
} from './makeFanoutQueueStorage.js';
import { runFanoutDeliveries } from './runFanoutDeliveries.js';

export type IFanoutDelivery<ROW> = {
  rows: readonly ROW[];
  lastIndex: number;
};

export type IFanoutEnrollmentError = IZerospinError<
  | 'fanout-subscriber-owner-mismatch'
  | 'repo-key-encode-failed'
  | 'aggregate-version-unsupported'
  | 'service-version-unsupported'
  | 'actor-version-unsupported'
  | 'agent-version-unsupported'
  | 'fanout-subscriber-unavailable'
  | 'fanout-subscriber-enroll-failed'
  | 'fanout-subscriber-index-invalid'
>;

export type IFanoutDeliveryQueue<
  NAME extends string,
  ROW,
  PAGE_ERROR,
> = RpcTarget & {
  readonly name: NAME;
  readonly _fanoutRow?: ROW;
  readonly drain: (throughIndex?: number) => Effect.Effect<void, unknown>;
  getPage(props: {
    afterIndex: number;
    maxIndex?: number;
  }): Promise<
    IRpcEnvelope<
      IFanoutDelivery<ROW>,
      IErrorJson<PAGE_ERROR | IZerospinError<'fanout-page-invalid'>>
    >
  >;
};

export type IFanoutQueue<
  NAME extends string = string,
  KEY extends Readonly<Record<string, unknown>> = Readonly<
    Record<string, unknown>
  >,
  ROW = unknown,
  PAGE_ERROR = never,
> = IFanoutDeliveryQueue<NAME, ROW, PAGE_ERROR> & {
  readonly _subscriberKey?: KEY;
  subscribe(
    props: KEY & { currentIndex: number },
  ): Promise<
    IRpcEnvelope<void, IErrorJson<IFanoutEnrollmentError | PAGE_ERROR>>
  >;
};

export type IFanoutQueueRow<
  QUEUE extends IFanoutQueue<
    string,
    Readonly<Record<string, unknown>>,
    unknown
  >,
> = NonNullable<QUEUE['_fanoutRow']>;

/**
 * Owner names the queue getter and requires its receiver capability. Subscribe props are typed on the queue
 * instance (`MatchParams` + `currentIndex`), not on this marker.
 */
export type IFanoutRepo<
  FANOUT_QUEUE_NAME extends string,
  _SUBSCRIBER extends IFanoutSubscriberRepo<{
    readonly name: FANOUT_QUEUE_NAME;
  }>,
> = {
  readonly [K in FANOUT_QUEUE_NAME]: RpcTarget;
};

export type IFanoutSubscriberRepo<QUEUE extends { readonly name: string }> = {
  readonly [K in `${QUEUE['name']}Subscriber`]: (
    sourceKey: never,
  ) => RpcTarget & {
    receive(
      delivery: IFanoutDelivery<unknown>,
    ): Promise<IRpcEnvelope<void, unknown>>;
  };
};

type IFanoutDeliveryProps<
  NAME extends string,
  COLUMNS extends IFanoutIdentityColumns,
  ROW,
  R,
  PAGE_ERROR,
> = {
  RpcTarget: typeof RpcTarget;
  managedRuntime: ManagedRuntime.ManagedRuntime<NoInfer<R>, unknown>;
  runInvocation: IWorkerInvocationRunner;
  encodeRpcOutcome: IWorkerRpcEncoder;
  background?: (promise: Promise<unknown>) => void;
  /** A Replay RPC can reach the queue before its source Chain has activated. */
  activate?: () => Promise<void>;
  name: NAME;
  recoveryRegistry: IRecoveryRegistry;
  db: IDb;
  subscriberTable: IFanoutSubscriberTable;
  subscriberIdentityColumns: COLUMNS;
  subscriberIndexColumn: AnySQLiteColumn<{ data: number | null }>;
  /** Owner-enrolled subscribers receive only positions after this fixed prefix. */
  subscriberPrefixColumn?: AnySQLiteColumn<{ data: number; notNull: true }>;
  availableSubscriberIdentities?: readonly IFanoutIdentity<COLUMNS>[];
  /** Commit source-owned acknowledgement work with the subscriber cursor. */
  acknowledge?(
    tx: ITx,
    identity: IFanoutIdentity<COLUMNS>,
    deliveredThrough: number,
  ): void;
  readTip(): number;
  readPage(page: {
    afterIndex: number;
    maxIndex?: number;
  }):
    | { rows: readonly { row: ROW; index: number }[]; lastIndex: number }
    | Effect.Effect<
        { rows: readonly { row: ROW; index: number }[]; lastIndex: number },
        PAGE_ERROR,
        R
      >;
  concurrency: number;
  subscribersWhere?: readonly (SQL | undefined)[];
  openReceiver(
    identity: IFanoutIdentity<COLUMNS>,
  ): Effect.Effect<IFanoutReceiver<ROW>, unknown, R>;
};

type IFanoutReceiver<ROW, RECEIVE_ERROR = unknown> = {
  [Symbol.dispose]?(): void;
  receive(
    delivery: IFanoutDelivery<NoInfer<ROW>>,
  ): PromiseLike<IRpcEnvelope<void, RECEIVE_ERROR>>;
};

function makeFanoutDelivery<
  NAME extends string,
  COLUMNS extends IFanoutIdentityColumns,
  ROW,
  R,
  PAGE_ERROR,
>(
  props: Omit<
    IFanoutDeliveryProps<NAME, COLUMNS, ROW, R, PAGE_ERROR>,
    'name' | 'concurrency' | 'openReceiver' | 'readPage'
  >,
  {
    name,
    concurrency,
    openReceiver,
    readPage,
  }: Pick<
    IFanoutDeliveryProps<NAME, COLUMNS, ROW, R, PAGE_ERROR>,
    'name' | 'concurrency' | 'openReceiver' | 'readPage'
  >,
) {
  const storage = makeFanoutQueueStorage(props);
  const {
    recoveryRegistry,
    readTip,
    RpcTarget,
    managedRuntime,
    runInvocation,
    encodeRpcOutcome,
    background,
  } = props;
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
    throw makeZerospinError({
      code: 'fanout-concurrency-invalid',
      message: 'Fanout concurrency must be a positive safe integer',
    });
  }
  const getSuffix = (page: { afterIndex: number; maxIndex?: number }) =>
    Effect.suspend(() => {
      const result = readPage(page);
      return Effect.isEffect(result) ? result : Effect.succeed(result);
    });
  /*
   * A source owns the acknowledgement cursor. Each delivery offers one
   * subscriber a page from retained history and waits for a durable reply.
   *
   * 1. Read through the boundary of this pass.
   * 2. Wait for the receiver to commit.
   * 3. Advance the source cursor.
   */
  const deliverFanoutSubscriber = Effect.fn(function* (
    subscriber: IFanoutSubscriber<IFanoutIdentity<COLUMNS>>,
    boundary: number,
    acknowledged: () => void,
  ): Effect.fn.Return<void, unknown, R> {
    // 1 — The page may end before the source tip. Only its last delivered
    // row can become this subscriber’s acknowledgement.
    const page = yield* getSuffix({
      afterIndex: subscriber.currentIndex,
      maxIndex: boundary,
    });
    const rows = page.rows.filter(entry => entry.index <= boundary);
    const deliveredThrough = rows.at(-1)?.index;
    if (deliveredThrough === undefined) {
      return yield* Effect.fail(
        makeZerospinError({
          code: 'fanout-delivery-history-missing',
          message: `Fanout history is unavailable after ${subscriber.currentIndex} through ${boundary}`,
        }),
      );
    }

    // 2 — A cold receiver may need to catch up from this queue before it
    // can answer. Keep the network round trip outside the source write.
    const delivery = {
      rows: rows.map(entry => entry.row),
      lastIndex: page.lastIndex,
    };
    yield* Effect.acquireUseRelease(
      openReceiver(subscriber.identity),
      receiver =>
        Effect.promise(() => receiver.receive(delivery)).pipe(
          Effect.flatMap(readRpcEnvelope),
        ),
      receiver => Effect.sync(() => receiver[Symbol.dispose]?.()),
    );

    // 3 — A lost reply leaves the cursor behind. A repeated delivery must
    // therefore be safe even after the receiver has applied this page.
    yield* storage.acknowledge(subscriber.identity, deliveredThrough);
    acknowledged();
  });

  class FanoutQueue extends RpcTarget {
    declare readonly _fanoutRow?: ROW;
    readonly name = name;
    readonly #wait = makeDeliveryDrain({
      name,
      recoveryRegistry,
      managedRuntime,
      runInvocation,
      ...(background === undefined ? {} : { background }),
      pending: (through = readTip()) =>
        storage.eligible(through, new Set(), 1).length > 0,
      deliver: (acknowledged, through, failed) =>
        runFanoutDeliveries({
          concurrency,
          readTip: () =>
            through === undefined ? readTip() : Math.min(through, readTip()),
          eligible: storage.eligible,
          deliver: (subscriber, boundary) =>
            deliverFanoutSubscriber(subscriber, boundary, acknowledged).pipe(
              Effect.tapCause(cause => Effect.sync(() => failed(cause))),
            ),
        }).pipe(
          Effect.scoped,
          Effect.flatMap(failure =>
            failure === undefined ? Effect.void : Effect.failCause(failure),
          ),
        ),
    });

    readonly drain = (throughIndex?: number) =>
      Effect.suspend(() =>
        this.#wait(
          throughIndex === undefined
            ? readTip()
            : Math.min(throughIndex, readTip()),
        ),
      );

    async getPage(pageProps: { afterIndex: number; maxIndex?: number }) {
      return managedRuntime.runPromise(
        makeFn('FanoutQueue.getPage')(function* () {
          const { afterIndex, maxIndex } = yield* Schema.decodeUnknownEffect(
            Schema.Struct({
              afterIndex: Schema.Number.check(
                Schema.isInt(),
                Schema.isGreaterThanOrEqualTo(0),
                Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
              ),
              maxIndex: Schema.optional(
                Schema.Number.check(
                  Schema.isInt(),
                  Schema.isGreaterThanOrEqualTo(0),
                  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
                ),
              ),
            }),
          )(pageProps, { onExcessProperty: 'ignore' }).pipe(
            mapParseError({
              code: 'fanout-page-invalid',
              prefix: 'Invalid fanout page request',
            }),
          );
          if (props.activate) yield* Effect.promise(props.activate);
          const suffix = yield* getSuffix({
            afterIndex,
            ...(maxIndex === undefined ? {} : { maxIndex }),
          });
          return {
            rows: suffix.rows.map(entry => entry.row),
            lastIndex: suffix.lastIndex,
          };
        })().pipe(encodeRpcOutcome),
      );
    }
  }

  return { FanoutQueue, storage };
}

/** An Archive subscriber is initialized by its Chain and advances on durable delivery. */
export function makeArchiveFanoutQueue<
  COLUMNS extends IFanoutIdentityColumns,
  ROW,
  R = never,
  PAGE_ERROR = never,
>(
  props: Omit<
    IFanoutDeliveryProps<'archiveFanout', COLUMNS, ROW, R, PAGE_ERROR>,
    | 'name'
    | 'concurrency'
    | 'subscriberPrefixColumn'
    | 'availableSubscriberIdentities'
    | 'subscribersWhere'
  >,
): IFanoutDeliveryQueue<'archiveFanout', ROW, PAGE_ERROR> {
  const readPage = props.readPage.bind(props);
  const readTip = props.readTip.bind(props);
  const openReceiver = props.openReceiver.bind(props);
  const acknowledge = props.acknowledge?.bind(props);
  const {
    RpcTarget,
    managedRuntime,
    runInvocation,
    encodeRpcOutcome,
    background,
    recoveryRegistry,
    db,
    subscriberTable,
    subscriberIdentityColumns,
    subscriberIndexColumn,
  } = props;
  const { FanoutQueue } = makeFanoutDelivery<
    'archiveFanout',
    COLUMNS,
    ROW,
    R,
    PAGE_ERROR
  >(
    {
      RpcTarget,
      managedRuntime,
      runInvocation,
      encodeRpcOutcome,
      ...(background === undefined ? {} : { background }),
      recoveryRegistry,
      readTip,
      db,
      subscriberTable,
      subscriberIdentityColumns,
      subscriberIndexColumn,
      ...(acknowledge === undefined ? {} : { acknowledge }),
    },
    { name: 'archiveFanout', concurrency: 1, readPage, openReceiver },
  );
  return new FanoutQueue();
}

export function makeFanoutQueue<
  NAME extends string,
  KEY extends Readonly<Record<string, unknown>>,
  SOURCE_KEY extends Readonly<Record<string, string | number | undefined>>,
  TABLE extends IFanoutSubscriberTable,
  COLUMNS extends IFanoutIdentityColumns,
  ROW,
  REPO_ERROR,
  RECEIVE_ERROR,
  R = never,
  INITIALIZATION_ERROR = unknown,
  PAGE_ERROR = never,
>(
  props: Omit<
    IFanoutDeliveryProps<NAME, COLUMNS, ROW, R, PAGE_ERROR>,
    'openReceiver' | 'subscriberTable' | 'managedRuntime'
  > & {
    subscriberTable: TABLE;
    managedRuntime: ManagedRuntime.ManagedRuntime<
      NoInfer<R>,
      INITIALIZATION_ERROR
    >;
    subscriberKeySchema: Schema.Codec<NoInfer<KEY>>;
    key: SOURCE_KEY;
    subscriberIdentityFromKey(
      key: KEY,
    ): Effect.Effect<
      IFanoutIdentity<COLUMNS>,
      IZerospinError<
        | 'repo-key-encode-failed'
        | 'aggregate-version-unsupported'
        | 'service-version-unsupported'
        | 'actor-version-unsupported'
        | 'agent-version-unsupported'
      >
    >;
    subscriberKeyFromIdentity(
      identity: IFanoutIdentity<COLUMNS>,
    ): Effect.Effect<
      KEY,
      IZerospinError<
        | 'repo-key-decode-failed'
        | 'aggregate-version-unsupported'
        | 'service-version-unsupported'
        | 'actor-version-unsupported'
        | 'agent-version-unsupported'
      >
    >;
    openReceiver(
      key: NoInfer<KEY>,
      source: NoInfer<SOURCE_KEY>,
    ): Effect.Effect<IFanoutReceiver<ROW, RECEIVE_ERROR>, REPO_ERROR, R>;
  },
): IFanoutQueue<NAME, KEY, ROW, PAGE_ERROR> {
  const key = props.key;
  const readTip = props.readTip.bind(props);
  const openReceiver = props.openReceiver.bind(props);
  const subscriberKeyFromIdentity = props.subscriberKeyFromIdentity.bind(props);
  const subscriberIdentityFromKey = props.subscriberIdentityFromKey.bind(props);
  const { FanoutQueue, storage } = makeFanoutDelivery<
    NAME,
    COLUMNS,
    ROW,
    R,
    PAGE_ERROR
  >(props, {
    name: props.name,
    concurrency: props.concurrency,
    readPage: props.readPage.bind(props),
    openReceiver: identity =>
      subscriberKeyFromIdentity(identity).pipe(
        Effect.flatMap(subscriberKey => openReceiver(subscriberKey, key)),
      ),
  });
  const {
    subscriberKeySchema,
    recoveryRegistry,
    subscriberIdentityColumns,
    availableSubscriberIdentities,
    managedRuntime,
    encodeRpcOutcome,
  } = props;
  const sourceKey: Readonly<Record<string, string | number | undefined>> = key;
  const getSubscriberIdentity = (params: KEY) =>
    Effect.gen(function* () {
      yield* Effect.all(
        Object.values(
          mapValues(sourceKey, (expected, field) =>
            Reflect.get(params, field) === expected
              ? Effect.void
              : Effect.fail(
                  makeZerospinError({
                    code: 'fanout-subscriber-owner-mismatch',
                    message: `Fanout subscriber key.${field} does not belong to this owner`,
                  }),
                ),
          ),
        ),
      );
      const identity = yield* subscriberIdentityFromKey(params);
      if (
        availableSubscriberIdentities !== undefined &&
        !availableSubscriberIdentities.some(available =>
          Object.values(
            mapValues(
              subscriberIdentityColumns,
              (_, field) => available[field] === identity[field],
            ),
          ).every(Boolean),
        )
      ) {
        return yield* Effect.fail(
          makeZerospinError({
            code: 'fanout-subscriber-unavailable',
            message: `Fanout subscriber ${JSON.stringify(identity)} has no available receiving code`,
          }),
        );
      }
      return identity;
    });

  class SubscribableFanoutQueue extends FanoutQueue {
    async subscribe(subscribeProps: KEY & { currentIndex: number }) {
      // Enrollment cannot wait for a drain awaiting this receiver's activation.

      return managedRuntime.runPromise(
        makeFn('FanoutQueue.subscribe')(function* () {
          const subscriberKey = yield* Schema.decodeUnknownEffect(
            subscriberKeySchema,
          )(subscribeProps, { onExcessProperty: 'ignore' }).pipe(
            mapParseError({
              code: 'repo-key-encode-failed',
              prefix: 'Invalid fanout subscriber identity',
            }),
          );
          const { currentIndex } = yield* Schema.decodeUnknownEffect(
            Schema.Struct({
              currentIndex: Schema.Number.check(
                Schema.isInt(),
                Schema.isGreaterThanOrEqualTo(0),
                Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
              ),
            }),
          )(subscribeProps, { onExcessProperty: 'ignore' }).pipe(
            mapParseError({
              code: 'fanout-subscriber-index-invalid',
              prefix: 'Invalid fanout subscriber index',
            }),
          );
          if (props.activate) yield* Effect.promise(props.activate);
          const lastIndex = readTip();
          if (currentIndex > lastIndex) {
            return yield* Effect.fail(
              makeZerospinError({
                code: 'fanout-subscriber-index-invalid',
                message: `Fanout subscriber index ${currentIndex} exceeds the committed source tip ${lastIndex}`,
              }),
            );
          }
          const identity = yield* getSubscriberIdentity(subscriberKey);
          yield* storage
            .enroll(identity, currentIndex)
            .pipe(recoveryRegistry.commitWithRecovery);
        })().pipe(encodeRpcOutcome),
      );
    }
  }

  return new SubscribableFanoutQueue();
}
