import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { ActorDeltaSchema } from '@zerospin/core/models/ActorDeltaSchema';
import { readEnrolledSelection } from '@zerospin/core/models/reads/readActorSelection';
import { ResourceEnvelopeJsonCodec } from '@zerospin/core/models/ResourceEnvelopeJsonCodec';
import {
  SelectionBindingSchema,
  selectionStreamKey,
  type ISelectionBinding,
} from '@zerospin/core/models/selectionBinding';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { makeTable, primitives } from '@zerospin/shapes';
import {
  and,
  countDistinct,
  eq,
  gt,
  isNull,
  lte,
  notExists,
  or,
  sql,
} from 'drizzle-orm';
import * as Schema from 'effect/Schema';

import {
  selectionBindingColumns,
  selectionBindingShape,
  selectionGraphColumns,
  selectionGraphWhere,
  subscriptionWhere,
  type ISelectionStreamWhere,
} from './selectionBindingColumns.js';

export const selectionDbConfig = makeDbConfig({
  tables: {
    selections: makeTable({
      name: 'selections',
      shape: {
        selectionId: primitives.integer({ primaryKey: true }),
        actorName: primitives.text(),
        actorVersion: primitives.integer(),
        aggregateName: primitives.text(),
        aggregateId: primitives.text(),
        serviceName: primitives.text(),
        tip: primitives.integer(),
      },
      indexes: [
        {
          name: 'selection_identity',
          columns: [...selectionGraphColumns],
          unique: true,
        },
      ],
    }),
    subscriptions: makeTable({
      name: 'subscriptions',
      shape: {
        subscriberId: primitives.integer({ primaryKey: true }),
        selectionId: primitives.integer(),
        ...selectionBindingShape,
        enrolledAt: primitives.integer(),
        acknowledgedIndex: primitives.integer({ nullable: true }),
        destinationIndex: primitives.integer(),
        acknowledgedCommandId: primitives.id({
          abbreviation: 'cmd',
          nullable: true,
        }),
        previousEndCommandId: primitives.id({
          abbreviation: 'cmd',
          nullable: true,
        }),
        startCommandId: primitives.id({ abbreviation: 'cmd', nullable: true }),
        stopSourceIndex: primitives.integer({ nullable: true }),
        stopSelectedThrough: primitives.integer({ nullable: true }),
        endCommandId: primitives.id({ abbreviation: 'cmd', nullable: true }),
      },
      indexes: [
        {
          name: 'subscription_identity',
          columns: [...selectionBindingColumns, 'subscriberId'],
        },
        { name: 'subscriptions_by_selection', columns: ['selectionId'] },
      ],
    }),
    retiredSelectionEvaluators: makeTable({
      name: 'retiredSelectionEvaluators',
      shape: {
        ...selectionBindingShape,
        stoppedSubscriberId: primitives.integer({ nullable: true }),
      },
      indexes: [
        {
          name: 'retired_selection_evaluator_identity',
          columns: [...selectionBindingColumns],
          unique: true,
        },
      ],
    }),
    pendingChanges: makeTable({
      name: 'pendingChanges',
      shape: {
        selectionId: primitives.integer(),
        sourceIndex: primitives.integer(),
        previousSourceIndex: primitives.integer(),
        changes: primitives.json({ schema: ActorDeltaSchema }),
      },
      indexes: [
        {
          name: 'pending_changes_by_selection',
          columns: ['selectionId', 'sourceIndex'],
          unique: true,
        },
      ],
    }),
    pendingBaselines: makeTable({
      name: 'pendingBaselines',
      shape: {
        subscriberId: primitives.integer({ primaryKey: true }),
        resources: primitives.json({
          schema: Schema.Array(ResourceEnvelopeJsonCodec),
        }),
      },
    }),
  },
});

const {
  selections,
  subscriptions,
  pendingChanges,
  retiredSelectionEvaluators,
} = selectionDbConfig.schema;

export const SelectionStopSchema = Schema.Struct({
  binding: SelectionBindingSchema,
  keepStream: Schema.Boolean,
});
export type ISelectionStop = typeof SelectionStopSchema.Type;

/** The stop and evaluator closure commit together. A repeat can only observe
 * its original interval, even after a different evaluator starts a successor. */
export const stopSelectionTx = makeTx('SelectionFanout.stop')(function* (
  tx: ITx,
  props: ISelectionStop,
  readSourceIndex: (tx: ITx) => number,
  streamWhere: ISelectionStreamWhere,
) {
  const { binding, keepStream } = props;
  const prior = tx
    .select()
    .from(retiredSelectionEvaluators)
    .where(subscriptionWhere(retiredSelectionEvaluators, binding))
    .get();
  if (prior) {
    if (prior.stoppedSubscriberId === null) return true;
    const stopped = tx
      .select({ endCommandId: subscriptions.endCommandId })
      .from(subscriptions)
      .where(eq(subscriptions.subscriberId, prior.stoppedSubscriberId))
      .get();
    if (!stopped) return yield* makeZerospinError('selection-binding-mismatch');
    return stopped.endCommandId !== null;
  }

  const active = keepStream
    ? undefined
    : tx
        .select({ subscription: subscriptions, tip: selections.tip })
        .from(subscriptions)
        .innerJoin(
          selections,
          eq(selections.selectionId, subscriptions.selectionId),
        )
        .where(
          and(
            streamWhere(subscriptions, binding),
            isNull(subscriptions.endCommandId),
          ),
        )
        .get();
  const stoppedSubscriberId = active?.subscription.subscriberId ?? null;
  if (active && active.subscription.stopSourceIndex === null) {
    const stopSourceIndex = readSourceIndex(tx);
    // A destination enrolled after the last selected change still owes its
    // baseline. Freeze its last owed update separately from the source stop.
    const stopSelectedThrough = Math.max(
      active.subscription.enrolledAt,
      active.tip,
    );
    if (stopSelectedThrough > stopSourceIndex) {
      return yield* makeZerospinError('selection-predecessor-mismatch');
    }
    tx.update(subscriptions)
      .set({ stopSourceIndex, stopSelectedThrough })
      .where(eq(subscriptions.subscriberId, active.subscription.subscriberId))
      .run();
  }
  tx.insert(retiredSelectionEvaluators)
    .values({ ...binding, stoppedSubscriberId })
    .run();
  return !active;
});

/** Reclaim only changes that no live or draining destination still owes. */
export function reclaimSelectionChanges(tx: ITx, selectionId: number) {
  const owesChange = tx
    .select({ id: subscriptions.subscriberId })
    .from(subscriptions)
    .where(
      and(
        eq(subscriptions.selectionId, pendingChanges.selectionId),
        isNull(subscriptions.endCommandId),
        gt(
          pendingChanges.sourceIndex,
          sql<number>`coalesce(${subscriptions.acknowledgedIndex}, ${subscriptions.enrolledAt})`,
        ),
        or(
          isNull(subscriptions.stopSelectedThrough),
          lte(pendingChanges.sourceIndex, subscriptions.stopSelectedThrough),
        ),
      ),
    );
  tx.delete(pendingChanges)
    .where(
      and(eq(pendingChanges.selectionId, selectionId), notExists(owesChange)),
    )
    .run();
}

type IReadinessCapture = {
  kv: SyncKvStorage;
  initializationId: string;
  publisherVersion: number;
};

function readinessBoundKey(
  binding: ISelectionBinding,
  capture: IReadinessCapture,
) {
  // Each family's exact publisher VersionRepo owns its own KV. A different
  // eligible evaluator can resume this stream under the same initialization ID.
  const { initializationId, publisherVersion } = capture;
  return (
    'selection-readiness-bound/' +
    JSON.stringify([
      initializationId,
      selectionStreamKey(binding, publisherVersion),
    ])
  );
}

type IReadinessBound = {
  materializedThrough: number;
  selectedThrough: number;
  subscriberId: number;
};

export function readSelectionReadinessBound(
  binding: ISelectionBinding,
  capture: IReadinessCapture,
) {
  return capture.kv.get<IReadinessBound>(readinessBoundKey(binding, capture));
}

export const aggregateSelectionBacklogLimit = 64;

export function countPendingSelectionCommits(db: IDb | ITx) {
  return db
    .select({ pending: countDistinct(pendingChanges.sourceIndex) })
    .from(pendingChanges)
    .get()!.pending;
}

/** The caller verifies both addresses against the accepted declarations and
 * arms recovery first. Keep that binding for delivery after eviction, when
 * only the source release is loaded. */
function* enrollSelection(
  tx: ITx,
  binding: ISelectionBinding,
  readSourceIndex: (tx: ITx) => number,
  streamWhere: ISelectionStreamWhere,
) {
  // Authorization can finish before the stop RPC reaches this Repo. The
  // durable exact evaluator closure rejects that delayed enrollment locally.
  if (
    tx
      .select({ systemId: retiredSelectionEvaluators.systemId })
      .from(retiredSelectionEvaluators)
      .where(subscriptionWhere(retiredSelectionEvaluators, binding))
      .get()
  ) {
    return yield* makeZerospinError('owner-release-retired');
  }
  const previous = tx
    .select()
    .from(subscriptions)
    .where(streamWhere(subscriptions, binding))
    .get();
  // Keep the first enrollment's immutable delivery binding while its interval
  // is live. Only a durably acknowledged End makes a new baseline possible.
  if (previous && previous.endCommandId === null) {
    if (previous.stopSourceIndex !== null) {
      return yield* makeZerospinError({
        code: 'selection-enrollment-stop-pending',
        extra: { retryable: true },
      });
    }
    return undefined;
  }

  const { actorName, actorVersion, aggregateName, aggregateId, serviceName } =
    binding;
  // The VersionRepo fixes the publisher's release and instance. Keep graphs
  // separate by subscribing owner and share them across its release versions.
  const selection =
    tx
      .select()
      .from(selections)
      .where(selectionGraphWhere(selections, binding))
      .get() ??
    tx
      .insert(selections)
      .values({
        selectionId: sql`NULL`,
        actorName,
        actorVersion,
        aggregateName,
        aggregateId,
        serviceName,
        tip: 0,
      })
      .returning()
      .get();

  const enrolledAt = readSourceIndex(tx);
  if (enrolledAt < Math.max(selection.tip, previous?.stopSourceIndex ?? 0)) {
    return yield* makeZerospinError('selection-predecessor-mismatch');
  }
  const subscription = tx
    .insert(subscriptions)
    .values({
      ...binding,
      selectionId: selection.selectionId,
      subscriberId: sql`NULL`,
      enrolledAt,
      acknowledgedIndex: null,
      destinationIndex: previous?.destinationIndex ?? 0,
      acknowledgedCommandId: previous?.endCommandId ?? null,
      previousEndCommandId: previous?.endCommandId ?? null,
      startCommandId: null,
      stopSourceIndex: null,
      stopSelectedThrough: null,
      endCommandId: null,
    })
    .returning({ subscriberId: subscriptions.subscriberId })
    .get();
  // Insert before deleting the previous SQLite row so a delayed response or
  // readiness bound can never address the successor with the old subscriber ID.
  // The successor carries the End assignment. Tombstones keep the old stop's
  // terminal success after its delivery progress is removed.
  if (previous) {
    tx.update(retiredSelectionEvaluators)
      .set({ stoppedSubscriberId: null })
      .where(
        eq(
          retiredSelectionEvaluators.stoppedSubscriberId,
          previous.subscriberId,
        ),
      )
      .run();
    tx.delete(subscriptions)
      .where(eq(subscriptions.subscriberId, previous.subscriberId))
      .run();
  }
  return subscription;
}

/** Freeze the selected rows and their position in the enrollment transaction.
 * A lost reply must retry the same start even after later source commits. */
export const enrollSelectionTx = makeTx('enrollSelectionTx')(function* (
  tx: ITx,
  binding: ISelectionBinding,
  release: IAnyAggregateRelease | IAnyServiceRelease,
  readSourceIndex: (tx: ITx) => number,
  streamWhere: ISelectionStreamWhere,
  capture?: IReadinessCapture,
) {
  const subscription = yield* enrollSelection(
    tx,
    binding,
    readSourceIndex,
    streamWhere,
  );
  if (subscription) {
    const resources = yield* readEnrolledSelection({
      db: tx,
      release,
      selection: binding,
    });
    const baseline = yield* selectionDbConfig.tables.pendingBaselines
      .encodeRow({ ...subscription, resources })
      .pipe(
        mapParseError({
          code: 'selection-change-encode-failed',
          prefix: 'Invalid initial selection',
        }),
      );
    tx.insert(selectionDbConfig.schema.pendingBaselines).values(baseline).run();
  }
  if (!capture) return;

  // Sync KV and SQL share this storage transaction. A lost RPC reply can
  // neither move the captured bound nor create another enrollment baseline.
  const row = tx
    .select({
      enrolledAt: subscriptions.enrolledAt,
      tip: selections.tip,
      subscriberId: subscriptions.subscriberId,
    })
    .from(subscriptions)
    .innerJoin(
      selections,
      eq(subscriptions.selectionId, selections.selectionId),
    )
    .where(
      and(
        streamWhere(subscriptions, binding),
        selectionGraphWhere(selections, subscriptions),
        isNull(subscriptions.stopSourceIndex),
      ),
    )
    .get();
  if (!row) return yield* makeZerospinError('selection-binding-mismatch');
  const saved = readSelectionReadinessBound(binding, capture);
  if (saved) {
    if (saved.subscriberId !== row.subscriberId) {
      return yield* makeZerospinError('selection-binding-mismatch');
    }
    return;
  }
  const materializedThrough = readSourceIndex(tx);
  const selectedThrough = Math.max(row.enrolledAt, row.tip);
  if (selectedThrough > materializedThrough) {
    return yield* makeZerospinError('selection-predecessor-mismatch');
  }
  capture.kv.put<IReadinessBound>(readinessBoundKey(binding, capture), {
    materializedThrough,
    selectedThrough,
    subscriberId: row.subscriberId,
  });
});
