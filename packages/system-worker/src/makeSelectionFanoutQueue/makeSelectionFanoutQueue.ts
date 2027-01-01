import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import type { ISelectionBinding } from '@zerospin/core/models/selectionBinding';
import type { ISelectionInput } from '@zerospin/core/models/selectionInput';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { and, asc, eq, gt, isNull, lt, lte, or, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import { pick } from 'es-toolkit';

import { validateAdmittedSelectionPrefix } from '../commandOperations/selectionAssignments.js';
import {
  selectionBatchLimit,
  type AggregateSelectionBatchSchema,
  type ServiceSelectionBatchSchema,
} from '../commandOperations/selectionDelivery.js';
import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';

import { makeSelectionDeliveryDrain } from './makeSelectionDeliveryDrain.js';
import {
  aggregateSelectionWhere,
  selectionBindingColumns,
  serviceSelectionWhere,
  subscriptionWhere,
} from './selectionBindingColumns.js';
import { selectionDbConfig } from './selectionStorage.js';

const { subscriptions, selections, pendingChanges, pendingBaselines } =
  selectionDbConfig.schema;

type IAggregateSource = {
  admitAggregateSelection: (
    delivery: Omit<typeof AggregateSelectionBatchSchema.Type, 'source'>,
  ) => Effect.Effect<unknown, unknown>;
};
type IServiceSource = {
  admitServiceSelection: (
    delivery: Omit<typeof ServiceSelectionBatchSchema.Type, 'source'>,
  ) => Effect.Effect<unknown, unknown>;
};
type IOffer = {
  binding: ISelectionBinding;
  inputs: readonly ISelectionInput[];
};
type IDelivery = ReturnType<typeof makeSelectionDelivery>;

function makeSelectionDelivery(
  send: (offer: IOffer) => Effect.Effect<unknown, unknown>,
) {
  return {
    limit: selectionBatchLimit,
    send: Effect.fn('SelectionFanout.send')(function* (props: IOffer) {
      const reply = yield* send(props);
      const admitted = yield* validateAdmittedSelectionPrefix({
        ...props,
        reply,
      });
      return admitted.sourceIndex;
    }),
  };
}

// Close the read transaction before calling the Chain. Concurrent writes
// may advance the tip, but cannot replace the pending baseline.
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
    if (acknowledgedIndex >= selection.tip) return { acknowledgedIndex };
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
    // A frozen baseline may be ahead of the shared selected tip. Its first
    // delta starts at enrolledAt when the shared predecessor is older.
    const inputs: ISelectionInput[] = [];
    let previousSourceIndex = acknowledgedIndex;
    for (const change of rows) {
      if (
        change.sourceIndex > selection.tip ||
        (change.previousSourceIndex !== previousSourceIndex &&
          !(
            previousSourceIndex === subscription.enrolledAt &&
            change.previousSourceIndex < subscription.enrolledAt
          ))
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
  const baseline = tx
    .select()
    .from(pendingBaselines)
    .where(eq(pendingBaselines.subscriberId, subscription.subscriberId))
    .get();
  if (!baseline) return yield* makeZerospinError('selection-change-invalid');
  const { resources } = yield* selectionDbConfig.tables.pendingBaselines
    .decodeRow(baseline)
    .pipe(
      mapParseError({
        code: 'selection-change-invalid',
        prefix: 'Invalid pending selection baseline',
      }),
    );
  const input: ISelectionInput = {
    _tag: 'Initial',
    sourceIndex: subscription.enrolledAt,
    changes: { upserted: resources, deleted: [] },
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
  },
) {
  const { subscriberId, binding, firstInput, sourceIndex } = props;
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
  if (!row || (firstInput._tag === 'Delta' && sourceIndex > row.tip)) {
    return yield* makeZerospinError('selection-acknowledgement-mismatch');
  }
  const { subscription } = row;
  const { selectionId, acknowledgedIndex } = subscription;
  if (firstInput._tag === 'Initial') {
    if (acknowledgedIndex !== null || sourceIndex !== subscription.enrolledAt) {
      return yield* makeZerospinError('selection-acknowledgement-mismatch');
    }
    tx.delete(pendingBaselines)
      .where(eq(pendingBaselines.subscriberId, subscriberId))
      .run();
  } else if (acknowledgedIndex !== firstInput.previousSourceIndex) {
    // The first predecessor must still match after the RPC.
    return yield* makeZerospinError('selection-acknowledgement-mismatch');
  }
  tx.update(subscriptions)
    .set({ acknowledgedIndex: sourceIndex })
    .where(eq(subscriptions.subscriberId, subscriberId))
    .run();

  // Discard changes only through the slowest destination's durable admission.
  // A subscriber awaiting its baseline still needs every change after enrollment.
  // Committing deletion without the cursor would strand it on a missing link.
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
  const { delivery, streamWhere } =
    'admitAggregateSelection' in source
      ? {
          delivery: makeSelectionDelivery(source.admitAggregateSelection),
          streamWhere: aggregateSelectionWhere,
        }
      : {
          delivery: makeSelectionDelivery(source.admitServiceSelection),
          streamWhere: serviceSelectionWhere,
        };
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
    });
    return sourceIndex;
  });
  const { catchup, drainBacklog } = makeSelectionDeliveryDrain({
    db,
    recoveryRegistry,
    streamWhere,
    due,
    deliver,
  });
  return { due, deliver, catchup, drainBacklog };
}
