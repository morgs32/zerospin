import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import { ActorDeltaSchema } from '@zerospin/core/models/ActorDeltaSchema';
import type { ISelectionBinding } from '@zerospin/core/models/selectionBinding';
import { makeTable, primitives } from '@zerospin/shapes';
import { and, eq, sql } from 'drizzle-orm';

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

const { selections, subscriptions } = selectionDbConfig.schema;

/** The caller verifies both addresses against the accepted declarations and
 * arms recovery first. Keep that binding for delivery after eviction, when
 * only the publisher's release is loaded. */
export const enrollSelectionTx = makeTx('enrollSelectionTx')(function* (
  tx: ITx,
  binding: ISelectionBinding,
) {
  const { actorName, actorVersion, aggregateId } = binding;
  // The source VersionRepo fixes the System and publishing release. SQLite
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

  // An initial admission reads all materialized rows, including branch and seed
  // rows. Only subsequent changes need retention from this enrollment point.
  tx.insert(subscriptions)
    .values({
      ...binding,
      selectionId: selection.selectionId,
      subscriberId: sql`NULL`,
      enrolledAt: selection.tip,
      acknowledgedIndex: null,
    })
    .onConflictDoNothing()
    .run();
});
