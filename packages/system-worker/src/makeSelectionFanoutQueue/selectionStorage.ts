import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { ActorDeltaSchema } from '@zerospin/core/models/ActorDeltaSchema';
import { readEnrolledSelection } from '@zerospin/core/models/reads/readActorSelection';
import { ResourceEnvelopeJsonCodec } from '@zerospin/core/models/ResourceEnvelopeJsonCodec';
import type { ISelectionBinding } from '@zerospin/core/models/selectionBinding';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { makeTable, primitives } from '@zerospin/shapes';
import { and, countDistinct, eq, sql } from 'drizzle-orm';
import * as Schema from 'effect/Schema';

import {
  selectionBindingColumns,
  selectionBindingShape,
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

type IReadinessCapture = { kv: SyncKvStorage; initializationId: string };

function readinessBoundKey(
  binding: ISelectionBinding,
  initializationId: string,
) {
  return (
    'selection-readiness-bound/' +
    JSON.stringify([
      initializationId,
      ...selectionBindingColumns.map(column => binding[column]),
    ])
  );
}

type IReadinessBound = {
  materializedThrough: number;
  selectedThrough: number;
};

export function readSelectionReadinessBound(
  binding: ISelectionBinding,
  capture: IReadinessCapture,
) {
  return capture.kv.get<IReadinessBound>(
    readinessBoundKey(binding, capture.initializationId),
  );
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
  // The first enrollment owns the delivery binding and frozen snapshot.
  // A verified equivalent consumer can share that progress even if its
  // catalog never included the release that supplied the delivery binding.
  if (
    tx
      .select({ subscriberId: subscriptions.subscriberId })
      .from(subscriptions)
      .where(streamWhere(subscriptions, binding))
      .get()
  ) {
    return undefined;
  }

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

  const enrolledAt = readSourceIndex(tx);
  if (enrolledAt < selection.tip) {
    return yield* makeZerospinError('selection-predecessor-mismatch');
  }
  return tx
    .insert(subscriptions)
    .values({
      ...binding,
      selectionId: selection.selectionId,
      subscriberId: sql`NULL`,
      enrolledAt,
      acknowledgedIndex: null,
    })
    .onConflictDoNothing()
    .returning({ subscriberId: subscriptions.subscriberId })
    .get();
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
  if (!capture || readSelectionReadinessBound(binding, capture)) return;

  // Sync KV and SQL share this storage transaction. A lost RPC reply can
  // neither move the captured bound nor create another enrollment baseline.
  const row = tx
    .select({ enrolledAt: subscriptions.enrolledAt, tip: selections.tip })
    .from(subscriptions)
    .innerJoin(
      selections,
      eq(subscriptions.selectionId, selections.selectionId),
    )
    .where(streamWhere(subscriptions, binding))
    .get();
  if (!row) return yield* makeZerospinError('selection-binding-mismatch');
  const materializedThrough = readSourceIndex(tx);
  const selectedThrough = Math.max(row.enrolledAt, row.tip);
  if (selectedThrough > materializedThrough) {
    return yield* makeZerospinError('selection-predecessor-mismatch');
  }
  capture.kv.put<IReadinessBound>(
    readinessBoundKey(binding, capture.initializationId),
    { materializedThrough, selectedThrough },
  );
});
