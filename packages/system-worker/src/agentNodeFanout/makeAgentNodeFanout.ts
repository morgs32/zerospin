import type { IDb } from '@zerospin/core/drizzle/types';
import {
  ensureZerospinError,
  makeZerospinError,
  type IZerospinErrorJson,
} from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import type { RpcTarget as WorkerRpcTarget } from 'cloudflare:workers';
import { eq, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import type * as ManagedRuntime from 'effect/ManagedRuntime';
import { isEqual } from 'es-toolkit';

import type { IAgentNodeExposedCommand } from '../agentNodeRepo/agentNodeRuntimeTypes.js';
import type { IFanoutDelivery } from '../makeFanoutQueue/makeFanoutQueue.js';
import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import type { IWorkerRpcEncoder } from '../runWorkerInvocation/runWorkerInvocation.js';

import { agentNodeFanoutDbConfig } from './agentNodeFanoutDbConfig.js';

const acknowledgement =
  agentNodeFanoutDbConfig.schema.nodeDeliveryAcknowledgement;

export type IAgentNodeFanout<KEY> = WorkerRpcTarget & {
  readonly name: 'nodeFanout';
  getPage(props: {
    afterIndex: number;
    maxIndex?: number;
  }): Promise<
    IRpcEnvelope<IFanoutDelivery<IAgentNodeExposedCommand>, IZerospinErrorJson>
  >;
  subscribe(
    props: KEY & { currentIndex: number },
  ): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
};

/** Deliver retained public history to the one recipient derived from this Chain's identity. */
export function makeAgentNodeFanout<
  KEY extends Readonly<Record<string, string | number>>,
  R,
>(props: {
  RpcTarget: typeof WorkerRpcTarget;
  db: IDb;
  key: KEY;
  enabled: () => boolean;
  recoveryRegistry: IRecoveryRegistry<R>;
  readTip(): number;
  managedRuntime: ManagedRuntime.ManagedRuntime<R, unknown>;
  encodeRpcOutcome: IWorkerRpcEncoder;
  readPage: (page: { afterIndex: number; maxIndex?: number }) => Effect.Effect<
    {
      rows: readonly { row: IAgentNodeExposedCommand; index: number }[];
      lastIndex: number;
    },
    unknown,
    R
  >;
  deliver: (
    delivery: IFanoutDelivery<IAgentNodeExposedCommand>,
  ) => Effect.Effect<void, unknown, R>;
}): IAgentNodeFanout<KEY> {
  const readTip = props.readTip.bind(props);
  const enabled = props.enabled.bind(props);
  const readPage = props.readPage.bind(props);
  const deliver = props.deliver.bind(props);
  const {
    db,
    key,
    recoveryRegistry,
    managedRuntime,
    RpcTarget,
    encodeRpcOutcome,
  } = props;
  const readCursor = () =>
    db.select().from(acknowledgement).get()?.acknowledgedIndex;
  const pending = () => {
    if (!enabled()) return false;
    const cursor = readCursor();
    return cursor !== undefined && cursor < readTip();
  };
  const drainPrefix = Effect.gen(function* () {
    const maxIndex = readTip();
    while (enabled()) {
      const cursor = readCursor();
      if (cursor === undefined || cursor >= maxIndex) return;
      const page = yield* readPage({ afterIndex: cursor, maxIndex });
      const through = page.rows.at(-1)?.index;
      if (through === undefined) {
        return yield* makeZerospinError('fanout-delivery-history-missing');
      }
      yield* deliver({
        rows: page.rows.map(entry => entry.row),
        lastIndex: page.lastIndex,
      });
      // A concurrent subscription can acknowledge a newer snapshot.
      db.update(acknowledgement)
        .set({
          acknowledgedIndex: sql`max(${acknowledgement.acknowledgedIndex}, ${through})`,
        })
        .where(eq(acknowledgement.singletonId, 1))
        .run();
    }
  });
  recoveryRegistry.register(
    'nodeFanout',
    Effect.gen(function* () {
      while (pending()) yield* drainPrefix;
    }),
    pending,
  );
  class AgentNodeFanout extends RpcTarget {
    readonly name = 'nodeFanout' as const;

    getPage(page: { afterIndex: number; maxIndex?: number }) {
      return managedRuntime.runPromise(
        Effect.gen(function* () {
          if (
            !Number.isSafeInteger(page.afterIndex) ||
            page.afterIndex < 0 ||
            (page.maxIndex !== undefined &&
              (!Number.isSafeInteger(page.maxIndex) || page.maxIndex < 0))
          ) {
            return yield* makeZerospinError('fanout-page-invalid');
          }
          const result = yield* readPage(page);
          return {
            rows: result.rows.map(entry => entry.row),
            lastIndex: result.lastIndex,
          };
        }).pipe(
          Effect.mapError(error =>
            ensureZerospinError({ code: 'agent-node-fanout-failed', error }),
          ),
          encodeRpcOutcome,
        ),
      );
    }

    subscribe(input: KEY & { currentIndex: number }) {
      return managedRuntime.runPromise(
        Effect.gen(function* () {
          const { currentIndex, ...recipient } = input;
          if (!isEqual(recipient, key)) {
            return yield* makeZerospinError('fanout-subscriber-owner-mismatch');
          }
          if (!enabled()) {
            return yield* makeZerospinError('fanout-subscriber-unavailable');
          }
          if (
            !Number.isSafeInteger(currentIndex) ||
            currentIndex < 0 ||
            currentIndex > readTip()
          ) {
            return yield* makeZerospinError('fanout-subscriber-index-invalid');
          }
          yield* Effect.sync(() => {
            db.insert(acknowledgement)
              .values({ singletonId: 1, acknowledgedIndex: currentIndex })
              .onConflictDoUpdate({
                target: acknowledgement.singletonId,
                set: {
                  acknowledgedIndex: sql`max(${acknowledgement.acknowledgedIndex}, ${currentIndex})`,
                },
              })
              .run();
          }).pipe(recoveryRegistry.commitWithRecovery);
        }).pipe(
          Effect.mapError(error =>
            ensureZerospinError({ code: 'agent-node-fanout-failed', error }),
          ),
          encodeRpcOutcome,
        ),
      );
    }
  }
  return new AgentNodeFanout();
}
