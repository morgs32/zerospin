import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { readEnrolledSelection } from '@zerospin/core/models/reads/readActorSelection';
import type { ISelectionBinding } from '@zerospin/core/models/selectionBinding';
import type { ISelectionInput } from '@zerospin/core/models/selectionInput';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { and, asc, eq, gt, isNull, lt, lte, or, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual, pick } from 'es-toolkit';

import {
  AssignmentSchema,
  validateAppliedSelectionPrefix,
} from '../commandOperations/selectionAssignments.js';
import {
  aggregateSelectionBatchLimit,
  type AggregateSelectionBatchSchema,
  type ServiceSelectionDeliverySchema,
} from '../commandOperations/selectionDelivery.js';
import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';

import { makeSelectionDeliveryDrain } from './makeSelectionDeliveryDrain.js';
import {
  selectionBindingColumns,
  subscriptionWhere,
} from './selectionBindingColumns.js';
import {
  aggregateSelectionDbConfig,
  selectionDbConfig,
} from './selectionStorage.js';

const { subscriptions, selections, pendingChanges } = selectionDbConfig.schema;
const { pendingBaselines } = aggregateSelectionDbConfig.schema;

type IAggregateSource = {
  admitAggregateSelection: (
    delivery: Omit<typeof AggregateSelectionBatchSchema.Type, 'source'>,
  ) => Effect.Effect<unknown, unknown>;
};
type IServiceSource = {
  getRelease: () => IAnyServiceRelease;
  admitServiceSelection: (
    delivery: Omit<typeof ServiceSelectionDeliverySchema.Type, 'source'>,
  ) => Effect.Effect<unknown, unknown>;
};
type IInitialRead = {
  tx: ITx;
  subscription: typeof subscriptions.$inferSelect;
  selection: typeof selections.$inferSelect;
};
type IOffer = {
  binding: ISelectionBinding;
  inputs: readonly ISelectionInput[];
};
type IInitialAcknowledgement = {
  tx: ITx;
  subscription: typeof subscriptions.$inferSelect;
  sourceIndex: number;
};
type IDelivery = ReturnType<
  typeof makeAggregateDelivery | typeof makeServiceDelivery
>;

function makeAggregateDelivery(source: IAggregateSource) {
  return {
    limit: aggregateSelectionBatchLimit,
    readInitial: Effect.fn('SelectionFanout.readAggregateBaseline')(function* (
      props: IInitialRead,
    ) {
      const { tx, subscription } = props;
      const { subscriberId, enrolledAt } = subscription;
      const baseline = tx
        .select()
        .from(pendingBaselines)
        .where(eq(pendingBaselines.subscriberId, subscriberId))
        .get();
      if (!baseline) {
        return yield* makeZerospinError('selection-change-invalid');
      }
      const { resources } =
        yield* aggregateSelectionDbConfig.tables.pendingBaselines
          .decodeRow(baseline)
          .pipe(
            mapParseError({
              code: 'selection-change-invalid',
              prefix: 'Invalid pending Aggregate baseline',
            }),
          );
      return { sourceIndex: enrolledAt, upserted: resources };
    }),
    send: Effect.fn('SelectionFanout.sendAggregateSelection')(function* (
      props: IOffer,
    ) {
      const { binding, inputs } = props;
      const reply = yield* source.admitAggregateSelection({ binding, inputs });
      const applied = yield* validateAppliedSelectionPrefix({
        binding,
        inputs,
        reply,
      });
      return applied.sourceIndex;
    }),
    acknowledgeInitial(props: IInitialAcknowledgement) {
      const { tx, subscription, sourceIndex } = props;
      // The applied prefix matches the exact offer. Release only that baseline.
      if (sourceIndex !== subscription.enrolledAt) return false;
      tx.delete(pendingBaselines)
        .where(eq(pendingBaselines.subscriberId, subscription.subscriberId))
        .run();
      return true;
    },
  };
}

function makeServiceDelivery(source: IServiceSource) {
  return {
    limit: 1,
    readInitial: Effect.fn('SelectionFanout.readServiceSnapshot')(function* (
      props: IInitialRead,
    ) {
      const { tx, selection } = props;
      const upserted = yield* readEnrolledSelection({
        db: tx,
        release: source.getRelease(),
        selection,
      });
      return { sourceIndex: selection.tip, upserted };
    }),
    send: Effect.fn('SelectionFanout.sendServiceSelection')(function* (
      props: IOffer,
    ) {
      const { binding, inputs } = props;
      const input = inputs[0]!;
      const reply = yield* source.admitServiceSelection({ binding, input });
      const assignment = yield* Schema.decodeUnknownEffect(AssignmentSchema)(
        reply,
        {
          onExcessProperty: 'error',
        },
      ).pipe(
        mapParseError({
          code: 'selection-acknowledgement-invalid',
          prefix: 'Invalid selection acknowledgement',
        }),
      );
      if (
        !isEqual(assignment.binding, binding) ||
        (input._tag === 'Delta' && assignment.sourceIndex !== input.sourceIndex)
      ) {
        return yield* makeZerospinError('selection-acknowledgement-mismatch');
      }
      return assignment.sourceIndex;
    }),
    acknowledgeInitial(props: IInitialAcknowledgement) {
      const { tx, subscription, sourceIndex } = props;
      const { enrolledAt, selectionId } = subscription;
      // AggregateChain may recover a previous initial assignment after a lost reply.
      if (sourceIndex <= enrolledAt) return sourceIndex === enrolledAt;
      return !!tx
        .select({ sourceIndex: pendingChanges.sourceIndex })
        .from(pendingChanges)
        .where(
          and(
            eq(pendingChanges.selectionId, selectionId),
            eq(pendingChanges.sourceIndex, sourceIndex),
          ),
        )
        .get();
    },
  };
}

// Close the read transaction before calling the Chain. Concurrent writes
// may advance the tip, but cannot replace a pending Aggregate baseline.
const readDeliveryTx = makeTx('SelectionFanout.readDelivery')(function* (
  tx: ITx,
  props: { subscriberId: number; delivery: IDelivery },
) {
  const { subscriberId, delivery } = props;
  const row = tx
    .select({ subscription: subscriptions, selection: selections })
    .from(subscriptions)
    .innerJoin(
      selections,
      eq(selections.selectionId, subscriptions.selectionId),
    )
    .where(eq(subscriptions.subscriberId, subscriberId))
    .get();
  if (!row) return yield* makeZerospinError('selection-binding-mismatch');
  const { subscription, selection } = row;
  const binding = pick(subscription, selectionBindingColumns);
  if (
    selection.actorName !== binding.actorName ||
    selection.actorVersion !== binding.actorVersion ||
    selection.aggregateId !== binding.aggregateId
  ) {
    return yield* makeZerospinError('selection-binding-mismatch');
  }
  const { acknowledgedIndex, selectionId } = subscription;
  if (acknowledgedIndex !== null) {
    if (acknowledgedIndex === selection.tip) return { acknowledgedIndex };
    const rows = tx
      .select()
      .from(pendingChanges)
      .where(
        and(
          eq(pendingChanges.selectionId, selectionId),
          gt(pendingChanges.sourceIndex, acknowledgedIndex),
        ),
      )
      .orderBy(asc(pendingChanges.sourceIndex))
      .limit(delivery.limit)
      .all();
    // Unrelated commits can leave gaps. Only the selected predecessor links
    // this change to the subscriber's cursor or the preceding batch entry.
    const inputs: ISelectionInput[] = [];
    let previousSourceIndex = acknowledgedIndex;
    for (const change of rows) {
      if (
        change.sourceIndex > selection.tip ||
        change.previousSourceIndex !== previousSourceIndex
      ) {
        // Deliver the linked prefix first. The next turn reports the gap.
        break;
      }
      const { sourceIndex, changes } =
        yield* selectionDbConfig.tables.pendingChanges.decodeRow(change).pipe(
          mapParseError({
            code: 'selection-change-invalid',
            prefix: 'Invalid pending selection change',
          }),
        );
      inputs.push({ _tag: 'Delta', sourceIndex, previousSourceIndex, changes });
      previousSourceIndex = sourceIndex;
    }
    if (!inputs.length) {
      return yield* makeZerospinError('selection-predecessor-mismatch');
    }
    return { binding, inputs };
  }
  const { sourceIndex, upserted } = yield* delivery.readInitial({
    tx,
    subscription,
    selection,
  });
  const input: ISelectionInput = {
    _tag: 'Initial',
    sourceIndex,
    changes: { upserted, deleted: [] },
  };
  return { binding, inputs: [input] };
});

const acknowledgeTx = makeTx('SelectionFanout.acknowledge')(function* (
  tx: ITx,
  props: {
    subscriberId: number;
    binding: ISelectionBinding;
    firstInput: ISelectionInput;
    sourceIndex: number;
    delivery: IDelivery;
  },
) {
  const { subscriberId, binding, firstInput, sourceIndex, delivery } = props;
  const row = tx
    .select({ subscription: subscriptions, tip: selections.tip })
    .from(subscriptions)
    .innerJoin(
      selections,
      eq(selections.selectionId, subscriptions.selectionId),
    )
    .where(
      and(
        eq(subscriptions.subscriberId, subscriberId),
        subscriptionWhere(subscriptions, binding),
      ),
    )
    .get();
  if (!row || sourceIndex > row.tip) {
    return yield* makeZerospinError('selection-acknowledgement-mismatch');
  }
  const { subscription } = row;
  const { selectionId, acknowledgedIndex } = subscription;
  if (firstInput._tag === 'Initial') {
    if (
      acknowledgedIndex !== null ||
      !delivery.acknowledgeInitial({ tx, subscription, sourceIndex })
    ) {
      return yield* makeZerospinError('selection-acknowledgement-mismatch');
    }
  } else if (acknowledgedIndex !== firstInput.previousSourceIndex) {
    // The first predecessor must still match after the RPC.
    return yield* makeZerospinError('selection-acknowledgement-mismatch');
  }
  tx.update(subscriptions)
    .set({ acknowledgedIndex: sourceIndex })
    .where(eq(subscriptions.subscriberId, subscriberId))
    .run();

  // A subscriber awaiting its first reply may need every change after enrollment.
  // Retiring the covered prefix and advancing the cursor must commit together.
  const through = tx
    .select({
      index: sql<number>`min(coalesce(${subscriptions.acknowledgedIndex}, ${subscriptions.enrolledAt}))`,
    })
    .from(subscriptions)
    .where(eq(subscriptions.selectionId, selectionId));
  tx.delete(pendingChanges)
    .where(
      and(
        eq(pendingChanges.selectionId, selectionId),
        lte(pendingChanges.sourceIndex, through),
      ),
    )
    .run();
});

export function makeSelectionFanoutQueue(
  props: (IAggregateSource | IServiceSource) & {
    db: IDb;
    recoveryRegistry: IRecoveryRegistry;
  },
) {
  const { db, recoveryRegistry, ...source } = props;
  const delivery =
    'admitAggregateSelection' in source
      ? makeAggregateDelivery(source)
      : makeServiceDelivery(source);
  const due = (limit = -1) =>
    db
      .select({ subscriberId: subscriptions.subscriberId })
      .from(subscriptions)
      .innerJoin(
        selections,
        eq(selections.selectionId, subscriptions.selectionId),
      )
      .where(
        or(
          isNull(subscriptions.acknowledgedIndex),
          lt(subscriptions.acknowledgedIndex, selections.tip),
        ),
      )
      .orderBy(subscriptions.subscriberId)
      .limit(limit)
      .all()
      .map(row => row.subscriberId);
  const deliver = Effect.fn('SelectionFanout.deliver')(function* (
    subscriberId: number,
  ) {
    const offer = yield* readDeliveryTx(db, { subscriberId, delivery });
    if ('acknowledgedIndex' in offer) return offer.acknowledgedIndex;
    const { binding, inputs } = offer;
    // One stalled Chain can occupy every slot through different subscriptions.
    // Treat a missing reply like a lost reply. The durable assignment makes
    // retry safe even if the Chain commits after this local deadline.
    const sourceIndex = yield* delivery.send(offer).pipe(
      Effect.timeoutOrElse({
        duration: '30 seconds',
        orElse: () =>
          Effect.fail(makeZerospinError('selection-admission-timeout')),
      }),
    );
    yield* acknowledgeTx(db, {
      subscriberId,
      binding,
      firstInput: inputs[0]!,
      sourceIndex,
      delivery,
    });
    return sourceIndex;
  });
  const catchup = makeSelectionDeliveryDrain({
    db,
    recoveryRegistry,
    due,
    deliver,
  });
  // Cold replay can fill the backlog before the Repo alarm is allowed to
  // start. Join the same drain as normal delivery, only for subscriptions
  // retaining deltas. An unacknowledged baseline alone consumes no capacity.
  const drainBacklog = Effect.gen(function* () {
    const behind = db
      .select({ subscription: subscriptions })
      .from(subscriptions)
      .innerJoin(
        selections,
        eq(selections.selectionId, subscriptions.selectionId),
      )
      .where(
        lt(
          sql<number>`coalesce(${subscriptions.acknowledgedIndex}, ${subscriptions.enrolledAt})`,
          selections.tip,
        ),
      )
      .all();
    // The drain owns concurrency and cooldowns. A different subscriber can
    // still reclaim space if one fails. Materialization rechecks capacity.
    yield* Effect.forEach(
      behind,
      ({ subscription }) =>
        Effect.exit(catchup(pick(subscription, selectionBindingColumns))),
      { concurrency: 'unbounded', discard: true },
    );
  });
  return { due, deliver, catchup, drainBacklog };
}
