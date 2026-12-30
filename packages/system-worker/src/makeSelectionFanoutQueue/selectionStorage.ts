import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { ActorDeltaSchema } from '@zerospin/core/models/ActorDeltaSchema';
import { readEnrolledSelection } from '@zerospin/core/models/reads/readActorSelection';
import { ResourceEnvelopeJsonCodec } from '@zerospin/core/models/ResourceEnvelopeJsonCodec';
import type { ISelectionBinding } from '@zerospin/core/models/selectionBinding';
import { mapParseError } from '@zerospin/error';
import { makeTable, primitives } from '@zerospin/shapes';
import { and, countDistinct, eq, sql } from 'drizzle-orm';
import * as Schema from 'effect/Schema';

import {
  selectionBindingColumns,
  selectionBindingShape,
} from './selectionBindingColumns.js';

export const selectionDbConfig = makeDbConfig({
  tables: {
    selections: makeTable({
      name: 'selections',
      shape: {
        selectionId: primitives.integer({ primaryKey: true }),
        actorName: primitives.text(),
        actorVersion: primitives.integer(),
        aggregateId: primitives.text(),
        tip: primitives.integer(),
      },
      indexes: [
        {
          name: 'selection_identity',
          columns: ['actorName', 'actorVersion', 'aggregateId'],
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
      },
      indexes: [
        {
          name: 'subscription_identity',
          columns: [...selectionBindingColumns],
          unique: true,
        },
        { name: 'subscriptions_by_selection', columns: ['selectionId'] },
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
  },
});

export const aggregateSelectionDbConfig = makeDbConfig({
  tables: {
    ...selectionDbConfig.tables,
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

const { selections, subscriptions, pendingChanges } = selectionDbConfig.schema;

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
function enrollSelection(tx: ITx, binding: ISelectionBinding) {
  const { actorName, actorVersion, aggregateId } = binding;
  // The source VersionRepo fixes the System and release. SQLite
  // assigns local integer keys so pending changes can share a compact index.
  const selection =
    tx
      .select()
      .from(selections)
      .where(
        and(
          eq(selections.actorName, actorName),
          eq(selections.actorVersion, actorVersion),
          eq(selections.aggregateId, aggregateId),
        ),
      )
      .get() ??
    tx
      .insert(selections)
      .values({
        selectionId: sql`NULL`,
        actorName,
        actorVersion,
        aggregateId,
        tip: 0,
      })
      .returning()
      .get();

  return tx
    .insert(subscriptions)
    .values({
      ...binding,
      selectionId: selection.selectionId,
      subscriberId: sql`NULL`,
      enrolledAt: selection.tip,
      acknowledgedIndex: null,
    })
    .onConflictDoNothing()
    .returning({ subscriberId: subscriptions.subscriberId })
    .get();
}

export const enrollServiceSelectionTx = makeTx('enrollServiceSelectionTx')(
  function* (tx: ITx, binding: ISelectionBinding) {
    enrollSelection(tx, binding);
  },
);

/** A Team can change before the first delivery or while its reply is lost.
 * Capture the selected rows alongside enrolledAt only for a new subscriber. */
export const enrollAggregateSelectionTx = makeTx('enrollAggregateSelectionTx')(
  function* (
    tx: ITx,
    binding: ISelectionBinding,
    release: IAnyAggregateRelease,
  ) {
    const subscription = enrollSelection(tx, binding);
    if (!subscription) return;
    const resources = yield* readEnrolledSelection({
      db: tx,
      release,
      selection: binding,
    });
    const baseline = yield* aggregateSelectionDbConfig.tables.pendingBaselines
      .encodeRow({ ...subscription, resources })
      .pipe(
        mapParseError({
          code: 'selection-change-encode-failed',
          prefix: 'Invalid initial Aggregate selection',
        }),
      );
    tx.insert(aggregateSelectionDbConfig.schema.pendingBaselines)
      .values(baseline)
      .run();
  },
);
