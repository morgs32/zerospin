import { AggregateReleaseSchema } from '@zerospin/core/aggregate/AggregateReleaseSchema';
import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { readEnrolledSelection } from '@zerospin/core/models/reads/readActorSelection';
import {
  SelectionBindingSchema,
  type ISelectionBinding,
} from '@zerospin/core/models/selectionBinding';
import {
  SelectionPositionSchema,
  type ISelectionInput,
} from '@zerospin/core/models/selectionInput';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { makeAbbreviationIdSchema } from '@zerospin/shapes';
import { and, asc, eq, gt, isNull, lt, lte, or, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual, pick } from 'es-toolkit';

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
const AssignmentSchema = Schema.Struct({
  binding: SelectionBindingSchema,
  sourceIndex: SelectionPositionSchema,
  destinationIndex: Schema.Int.check(Schema.isGreaterThan(0)),
  id: makeAbbreviationIdSchema('cmd'),
});
const AppliedAssignmentSchema = Schema.Struct({
  ...AssignmentSchema.fields,
  applied: Schema.Literal(true),
});
type IRelease = IAnyAggregateRelease | IAnyServiceRelease;
type ISelectionDelivery = {
  binding: ISelectionBinding;
  input: ISelectionInput;
};

// Close the read transaction before calling the Chain. Concurrent writes
// may advance the tip, but cannot replace a pending Aggregate baseline.
const readDeliveryTx = makeTx('SelectionFanout.readDelivery')(function* (
  tx: ITx,
  props: { subscriberId: number; release: IRelease },
) {
  const { subscriberId, release } = props;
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
    const row = tx
      .select()
      .from(pendingChanges)
      .where(
        and(
          eq(pendingChanges.selectionId, selectionId),
          gt(pendingChanges.sourceIndex, acknowledgedIndex),
        ),
      )
      .orderBy(asc(pendingChanges.sourceIndex))
      .limit(1)
      .get();
    if (
      !row ||
      row.sourceIndex > selection.tip ||
      row.previousSourceIndex !== acknowledgedIndex
    ) {
      return yield* makeZerospinError('selection-predecessor-mismatch');
    }
    const { sourceIndex, previousSourceIndex, changes } =
      yield* selectionDbConfig.tables.pendingChanges.decodeRow(row).pipe(
        mapParseError({
          code: 'selection-change-invalid',
          prefix: 'Invalid pending selection change',
        }),
      );
    return {
      binding,
      input: {
        _tag: 'Delta' as const,
        sourceIndex,
        previousSourceIndex,
        changes,
      },
    };
  }
  if (Schema.is(AggregateReleaseSchema)(release)) {
    const baseline = tx
      .select()
      .from(pendingBaselines)
      .where(eq(pendingBaselines.subscriberId, subscriberId))
      .get();
    if (!baseline) return yield* makeZerospinError('selection-change-invalid');
    const { resources } =
      yield* aggregateSelectionDbConfig.tables.pendingBaselines
        .decodeRow(baseline)
        .pipe(
          mapParseError({
            code: 'selection-change-invalid',
            prefix: 'Invalid pending Aggregate baseline',
          }),
        );
    return {
      binding,
      input: {
        _tag: 'Initial' as const,
        sourceIndex: subscription.enrolledAt,
        changes: { upserted: resources, deleted: [] },
      },
    };
  }
  const upserted = yield* readEnrolledSelection({ db: tx, release, selection });
  const input: ISelectionInput = {
    _tag: 'Initial',
    sourceIndex: selection.tip,
    changes: { upserted, deleted: [] },
  };
  return { binding, input };
});

// A Service source can recover a previous initial assignment. An Aggregate
// source always offers and acknowledges the captured enrollment position.
const acknowledgeTx = makeTx('SelectionFanout.acknowledge')(function* (
  tx: ITx,
  props: {
    subscriberId: number;
    release: IRelease;
    delivery: ISelectionDelivery;
    assignment: typeof AssignmentSchema.Type;
  },
) {
  const { subscriberId, release, delivery, assignment } = props;
  const { binding, input } = delivery;
  const { sourceIndex } = assignment;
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
  if (!row || !isEqual(assignment.binding, binding) || sourceIndex > row.tip) {
    return yield* makeZerospinError('selection-acknowledgement-mismatch');
  }
  const { selectionId, enrolledAt, acknowledgedIndex } = row.subscription;
  if (input._tag === 'Initial' && Schema.is(AggregateReleaseSchema)(release)) {
    if (
      acknowledgedIndex !== null ||
      sourceIndex !== enrolledAt ||
      sourceIndex !== input.sourceIndex
    ) {
      return yield* makeZerospinError('selection-acknowledgement-mismatch');
    }
    tx.delete(pendingBaselines)
      .where(eq(pendingBaselines.subscriberId, subscriberId))
      .run();
  } else if (input._tag === 'Initial') {
    if (
      acknowledgedIndex !== null ||
      sourceIndex < enrolledAt ||
      (sourceIndex !== enrolledAt &&
        !tx
          .select({ sourceIndex: pendingChanges.sourceIndex })
          .from(pendingChanges)
          .where(
            and(
              eq(pendingChanges.selectionId, selectionId),
              eq(pendingChanges.sourceIndex, sourceIndex),
            ),
          )
          .get())
    ) {
      return yield* makeZerospinError('selection-acknowledgement-mismatch');
    }
  } else if (
    acknowledgedIndex !== input.previousSourceIndex ||
    sourceIndex !== input.sourceIndex
  ) {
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

export function makeSelectionFanoutQueue(props: {
  db: IDb;
  getRelease: () => IRelease;
  recoveryRegistry: IRecoveryRegistry;
  admit: (delivery: ISelectionDelivery) => Effect.Effect<unknown, unknown>;
}) {
  const { db, getRelease, recoveryRegistry, admit } = props;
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
    const release = getRelease();
    const delivery = yield* readDeliveryTx(db, { subscriberId, release });
    if ('acknowledgedIndex' in delivery) return delivery.acknowledgedIndex;
    // One stalled Chain can occupy every slot through different subscriptions.
    // Treat a missing reply like a lost reply. The durable assignment makes
    // retry safe even if the Chain commits after this local deadline.
    const reply = yield* admit(delivery).pipe(
      Effect.timeoutOrElse({
        duration: '30 seconds',
        orElse: () =>
          Effect.fail(makeZerospinError('selection-admission-timeout')),
      }),
    );
    // An Aggregate keeps its input until ServiceChain verifies application
    // on the pinned ServiceVersionRepo. Service sources stop at admission.
    const Acknowledgement = Schema.is(AggregateReleaseSchema)(release)
      ? AppliedAssignmentSchema
      : AssignmentSchema;
    const assignment = yield* Schema.decodeUnknownEffect(Acknowledgement)(
      reply,
      { onExcessProperty: 'error' },
    ).pipe(
      mapParseError({
        code: 'selection-acknowledgement-invalid',
        prefix: 'Invalid selection acknowledgement',
      }),
    );
    yield* acknowledgeTx(db, { subscriberId, release, delivery, assignment });
    return assignment.sourceIndex;
  });
  const catchup = makeSelectionDeliveryDrain({
    db,
    recoveryRegistry,
    due,
    deliver,
  });
  return { due, deliver, catchup };
}
