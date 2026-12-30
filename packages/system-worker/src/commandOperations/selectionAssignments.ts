import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import type { ISelectionBinding } from '@zerospin/core/models/selectionBinding';
import type { ISelectionInput } from '@zerospin/core/models/selectionInput';
import { makeZerospinError } from '@zerospin/error';
import { makeTable, primitives } from '@zerospin/shapes';
import { and, asc, desc, eq, lte } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import {
  selectionBindingColumns,
  selectionBindingShape,
  subscriptionWhere,
} from '../makeSelectionFanoutQueue/selectionBindingColumns.js';

// Commands own their inputs. This index survives compaction so a retry can
// find the original assignment and readiness can check every covered command.
export const selectionAssignmentDbConfig = makeDbConfig({
  tables: {
    selectionAssignments: makeTable({
      name: 'selectionAssignments',
      shape: {
        ...selectionBindingShape,
        sourceIndex: primitives.integer(),
        destinationIndex: primitives.integer({ primaryKey: true }),
        id: primitives.id({ abbreviation: 'cmd' }),
      },
      indexes: [
        {
          name: 'selection_assignment_order',
          columns: [...selectionBindingColumns, 'sourceIndex'],
          unique: true,
        },
      ],
    }),
  },
});

const table = selectionAssignmentDbConfig.schema.selectionAssignments;
const { destinationIndex, sourceIndex, id } = table;

function assignments(db: IDb) {
  return db.select({ destinationIndex, sourceIndex, id }).from(table);
}

// The snapshot can first reach the Chain after catch-up captured its tip.
// Only that initial assignment may satisfy a wait below its own position.
export function readSelectionAssignments(props: {
  db: IDb;
  binding: ISelectionBinding;
  through: number;
}) {
  const { db, binding, through } = props;
  const where = subscriptionWhere(table, binding);
  const covered = assignments(db)
    .where(and(where, lte(sourceIndex, through)))
    .orderBy(asc(sourceIndex))
    .all();
  return covered.length
    ? covered
    : assignments(db).where(where).orderBy(asc(sourceIndex)).limit(1).all();
}

/** A binding can have only one initial command. ServiceChain checks that
 * retry against the pinned baseline. AggregateChain allows a newer Service
 * snapshot to recover the first assignment. */
export const readSelectionPosition = Effect.fn('readSelectionPosition')(
  function* (props: {
    tx: ITx;
    binding: ISelectionBinding;
    input: ISelectionInput;
  }) {
    const { tx, binding, input } = props;
    const where = subscriptionWhere(table, binding);
    if (input._tag === 'Initial') {
      return assignments(tx)
        .where(where)
        .orderBy(asc(sourceIndex))
        .limit(1)
        .get();
    }
    const previous = assignments(tx)
      .where(where)
      .orderBy(desc(sourceIndex))
      .limit(1)
      .get();
    if (previous && previous.sourceIndex >= input.sourceIndex) {
      const prior = assignments(tx)
        .where(and(where, eq(sourceIndex, input.sourceIndex)))
        .get();
      if (prior) return prior;
    }
    if (previous?.sourceIndex !== input.previousSourceIndex) {
      return yield* makeZerospinError('selection-predecessor-mismatch');
    }
    return undefined;
  },
);
