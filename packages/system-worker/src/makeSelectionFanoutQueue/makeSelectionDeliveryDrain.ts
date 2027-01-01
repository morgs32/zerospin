import type { IDb } from '@zerospin/core/drizzle/types';
import type { ISelectionBinding } from '@zerospin/core/models/selectionBinding';
import { makeZerospinError } from '@zerospin/error';
import { and, eq, isNull } from 'drizzle-orm';
import type * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { withCallerLifetime } from '../SystemApi/makeCallerLifetime.js';

import { type ISelectionStreamWhere } from './selectionBindingColumns.js';
import {
  aggregateSelectionBacklogLimit,
  countPendingSelectionCommits,
  selectionDbConfig,
} from './selectionStorage.js';

const { subscriptions, selections } = selectionDbConfig.schema;
type IResume = (result: Effect.Effect<number, unknown>) => void;

export function makeSelectionDeliveryDrain(props: {
  db: IDb;
  recoveryRegistry: IRecoveryRegistry;
  streamWhere: ISelectionStreamWhere;
  due: (limit?: number) => number[];
  deliver: (subscriberId: number) => Effect.Effect<number, unknown>;
}) {
  const { db, recoveryRegistry, streamWhere, due, deliver } = props;
  const waiters = new Map<number, Map<IResume, number>>();
  const capacityWaiters = new Map<
    (result: Effect.Effect<void>) => void,
    number
  >();
  const inFlight = new Set<number>();
  const failures = new Map<
    number,
    { cause: Cause.Cause<unknown>; retryAt: number }
  >();

  let round: number[] = [];
  let filling = false;

  function settle(id: number, exit: Exit.Exit<number, unknown>) {
    inFlight.delete(id);
    if (Exit.isFailure(exit)) {
      failures.set(id, { cause: exit.cause, retryAt: Date.now() + 1_000 });
    }
    const waiting = waiters.get(id);
    if (!waiting) return;
    for (const [resume, through] of waiting) {
      if (Exit.isSuccess(exit) && exit.value < through) continue;
      waiting.delete(resume);
      resume(
        Exit.isFailure(exit)
          ? Effect.failCause(exit.cause)
          : Effect.succeed(through),
      );
    }
    if (!waiting.size) waiters.delete(id);
  }

  // Each due subscriber gets one turn per round. A completed turn frees its
  // slot immediately, even when another Chain still owes a reply.
  function start() {
    // A synchronous delivery can settle before its launcher returns.
    if (filling) return;
    filling = true;
    try {
      while (inFlight.size < 4) {
        if (!round.length) {
          const now = Date.now();
          round = due()
            .filter(
              id =>
                !inFlight.has(id) && (failures.get(id)?.retryAt ?? 0) <= now,
            )
            .reverse();
        }
        const id = round.pop();
        if (id === undefined) return;
        failures.delete(id);
        inFlight.add(id);
        recoveryRegistry.start(
          deliver(id).pipe(
            Effect.onExit(exit =>
              Effect.sync(() => {
                settle(id, exit);
                start();
              }),
            ),
            Effect.asVoid,
          ),
        );
      }
    } finally {
      filling = false;
      if (capacityWaiters.size) {
        const pending = countPendingSelectionCommits(db);
        for (const [resume, limit] of capacityWaiters) {
          if (pending >= limit && inFlight.size) continue;
          capacityWaiters.delete(resume);
          resume(Effect.void);
        }
      }
    }
  }
  // The alarm must still see due work while every recipient is cooling down.
  recoveryRegistry.registerDrain(
    'selectionFanout',
    () => due(1).length > 0,
    start,
  );

  // Install the waiter in the same synchronous turn as reading admission progress.
  // Cancelling it only detaches the caller. The Repo owns all delivery work.
  const wait = (
    binding: ISelectionBinding,
    bound?: { selectedThrough: number; subscriberId: number },
  ) =>
    Effect.callback<number, unknown>(resume => {
      const row = db
        .select({
          subscriberId: subscriptions.subscriberId,
          acknowledgedIndex: subscriptions.acknowledgedIndex,
          enrolledAt: subscriptions.enrolledAt,
          tip: selections.tip,
        })
        .from(subscriptions)
        .innerJoin(
          selections,
          eq(subscriptions.selectionId, selections.selectionId),
        )
        .where(
          and(
            streamWhere(subscriptions, binding),
            isNull(subscriptions.stopSourceIndex),
            bound
              ? eq(subscriptions.subscriberId, bound.subscriberId)
              : undefined,
            eq(selections.actorName, binding.actorName),
            eq(selections.actorVersion, binding.actorVersion),
            eq(selections.aggregateId, binding.aggregateId),
          ),
        )
        .get();
      if (!row) {
        resume(Effect.fail(makeZerospinError('selection-binding-mismatch')));
        return;
      }
      const { subscriberId, acknowledgedIndex } = row;
      const through =
        bound?.selectedThrough ?? Math.max(row.enrolledAt, row.tip);
      if (
        through < row.enrolledAt ||
        through > Math.max(row.enrolledAt, row.tip)
      ) {
        resume(Effect.fail(makeZerospinError('selection-outcome-mismatch')));
        return;
      }
      if (acknowledgedIndex !== null && acknowledgedIndex >= through) {
        resume(Effect.succeed(through));
        return;
      }
      const failure = failures.get(subscriberId);
      if (failure && failure.retryAt > Date.now()) {
        resume(Effect.failCause(failure.cause));
        return;
      }
      const waiting = waiters.get(subscriberId) ?? new Map<IResume, number>();
      waiters.set(subscriberId, waiting);
      waiting.set(resume, through);
      start();
      return Effect.sync(() => {
        waiting.delete(resume);
        if (!waiting.size) waiters.delete(subscriberId);
      });
    });
  // A cold pull can fill the queue before the alarm can run. Wait for one
  // distinct commit to be reclaimed or until all attempts have settled.
  // The materialization transaction rechecks capacity on retry.
  const drainBacklog = (limit = aggregateSelectionBacklogLimit) =>
    Effect.callback<void>(resume => {
      // Another delivery can complete after rollback but before this waiter.
      if (countPendingSelectionCommits(db) < limit) return resume(Effect.void);
      capacityWaiters.set(resume, limit);
      start();
      return Effect.sync(() => {
        capacityWaiters.delete(resume);
      });
    });
  const catchup = Effect.fn('SelectionFanout.catchup')(
    (
      binding: ISelectionBinding,
      callerLifetime?: ReadableStream<Uint8Array>,
      bound?: { selectedThrough: number; subscriberId: number },
    ) => withCallerLifetime(wait(binding, bound), callerLifetime),
  );
  return { catchup, drainBacklog };
}
