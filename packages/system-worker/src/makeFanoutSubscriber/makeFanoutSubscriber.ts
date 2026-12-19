import {
  mapParseError,
  type IErrorJson,
  type IZerospinError,
} from '@zerospin/error';
import { makeFn, type IRpcEnvelope } from '@zerospin/logger';
import type { RpcTarget } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import type * as ManagedRuntime from 'effect/ManagedRuntime';
import * as Schema from 'effect/Schema';

import type { IFanoutDelivery } from '../makeFanoutQueue/makeFanoutQueue.js';
import type { IWorkerRpcEncoder } from '../runWorkerInvocation/runWorkerInvocation.js';

import type {
  ICatchupBoundaryError,
  IFanoutSubscriberOptions,
} from './fanoutSubscriberOptions.js';
import { runFanoutCatchup } from './runFanoutCatchup.js';
import { subscribeFanout } from './subscribe.js';

export type IFanoutSubscriberCapability<
  NAME extends string,
  ROW,
  RECEIVE_ERROR,
  REPO_ERROR,
  PAGE_ERROR,
  SUBSCRIBE_ERROR,
> = RpcTarget & {
  readonly name: NAME;
  receive(
    delivery: IFanoutDelivery<ROW>,
  ): Promise<
    IRpcEnvelope<
      void,
      IErrorJson<RECEIVE_ERROR | IZerospinError<'fanout-delivery-invalid'>>
    >
  >;
  catchup(
    index?: number,
  ): Promise<
    IRpcEnvelope<
      void,
      IErrorJson<
        RECEIVE_ERROR | REPO_ERROR | PAGE_ERROR | ICatchupBoundaryError
      >
    >
  >;
  subscribe(
    index?: number,
  ): Promise<
    IRpcEnvelope<
      void,
      IErrorJson<
        | RECEIVE_ERROR
        | REPO_ERROR
        | PAGE_ERROR
        | SUBSCRIBE_ERROR
        | ICatchupBoundaryError
      >
    >
  >;
};

/**
 * One subscriber binds its source and durable cursor for push and pull.
 * The RPC prototype exposes receive, catchup and subscribe to that source.
 *
 * 1. Bind the receiver to its local runtime.
 * 2. Expose the three entry points.
 */
export const makeFanoutSubscriber = <
  NAME extends string,
  SOURCE_KEY extends Readonly<Record<string, string | number | undefined>>,
  KEY extends Readonly<Record<string, string | number | undefined>>,
  ROW,
  PAGE_ERROR,
  SUBSCRIBE_ERROR,
  RECEIVE_ERROR,
  REPO_ERROR,
  R = never,
>(
  props: IFanoutSubscriberOptions<
    NAME,
    SOURCE_KEY,
    KEY,
    ROW,
    PAGE_ERROR,
    SUBSCRIBE_ERROR,
    RECEIVE_ERROR,
    REPO_ERROR,
    R
  > & {
    RpcTarget: typeof RpcTarget;
    managedRuntime: ManagedRuntime.ManagedRuntime<NoInfer<R>, unknown>;
    encodeRpcOutcome: IWorkerRpcEncoder;
  },
): IFanoutSubscriberCapability<
  NAME,
  ROW,
  RECEIVE_ERROR,
  REPO_ERROR,
  PAGE_ERROR,
  SUBSCRIBE_ERROR
> => {

  // 1 — Capture the source and receiver once so a caller cannot redirect a page.
  const { name, receive, RpcTarget, managedRuntime, encodeRpcOutcome } = props;

  // 2 — Only prototype methods are remote. The name field stays local.
  class FanoutSubscriber extends RpcTarget {
    name: NAME;

    constructor() {
      super();
      this.name = name;
    }

    async receive(delivery: IFanoutDelivery<ROW>) {
      return managedRuntime.runPromise(
        makeFn('FanoutSubscriber.receive')(function* () {
          yield* Schema.decodeUnknownEffect(
            Schema.Struct({
              rows: Schema.Array(Schema.Unknown),
              lastIndex: Schema.Number.check(
                Schema.isInt(),
                Schema.isGreaterThanOrEqualTo(0),
                Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
              ),
            }),
          )(delivery, { onExcessProperty: 'ignore' }).pipe(
            mapParseError({
              code: 'fanout-delivery-invalid',
              prefix: 'Invalid fanout delivery',
            }),
          );
          yield* receive(delivery, 'push');
        })().pipe(encodeRpcOutcome),
      );
    }

    catchup(index?: number) {
      return managedRuntime.runPromise(
        makeFn('FanoutSubscriber.catchup')(function* () {
          const decodedIndex = yield* Schema.decodeUnknownEffect(
            Schema.UndefinedOr(
              Schema.Number.check(
                Schema.isInt(),
                Schema.isGreaterThanOrEqualTo(0),
                Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
              ),
            ),
          )(index).pipe(
            mapParseError({
              code: 'fanout-catchup-index-invalid',
              prefix: 'Invalid fanout catch-up index',
            }),
          );
          yield* runFanoutCatchup(props, decodedIndex).pipe(Effect.asVoid);
        })().pipe(encodeRpcOutcome),
      );
    }

    subscribe(index?: number) {
      return managedRuntime.runPromise(
        makeFn('FanoutSubscriber.subscribe')(function* () {
          const decodedIndex = yield* Schema.decodeUnknownEffect(
            Schema.UndefinedOr(
              Schema.Number.check(
                Schema.isInt(),
                Schema.isGreaterThanOrEqualTo(0),
                Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
              ),
            ),
          )(index).pipe(
            mapParseError({
              code: 'fanout-catchup-index-invalid',
              prefix: 'Invalid fanout subscription index',
            }),
          );
          yield* subscribeFanout(props, decodedIndex);
        })().pipe(encodeRpcOutcome),
      );
    }
  }

  return new FanoutSubscriber();
};
