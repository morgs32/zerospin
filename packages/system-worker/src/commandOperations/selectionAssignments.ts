import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import {
  SelectionBindingSchema,
  type ISelectionBinding,
} from '@zerospin/core/models/selectionBinding';
import {
  SelectionPositionSchema,
  type ISelectionInput,
} from '@zerospin/core/models/selectionInput';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import {
  makeAbbreviationIdSchema,
  makeTable,
  primitives,
} from '@zerospin/shapes';
import { and, asc, desc, eq, lte } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import {
  selectionBindingColumns,
  selectionBindingShape,
  subscriptionWhere,
} from '../makeSelectionFanoutQueue/selectionBindingColumns.js';

export const AssignmentSchema = Schema.Struct({
  binding: SelectionBindingSchema,
  sourceIndex: SelectionPositionSchema,
  destinationIndex: Schema.Int.check(Schema.isGreaterThan(0)),
  id: makeAbbreviationIdSchema('cmd'),
});
const AppliedAssignmentsSchema = Schema.NonEmptyArray(
  Schema.Struct({
    ...AssignmentSchema.fields,
    applied: Schema.Literal(true),
  }),
);

// Other Service commands may interleave, so destination positions must
// advance while source positions must match the offered prefix exactly.
export const validateAppliedSelectionPrefix = Effect.fn(
  'validateAppliedSelectionPrefix',
)(function* (props: {
  binding: ISelectionBinding;
  inputs: readonly ISelectionInput[];
  reply: unknown;
}) {
  const { binding, inputs, reply } = props;
  const applied = yield* Schema.decodeUnknownEffect(AppliedAssignmentsSchema)(
    reply,
    { onExcessProperty: 'error' },
  ).pipe(
    mapParseError({
      code: 'selection-acknowledgement-invalid',
      prefix: 'Invalid applied selection assignments',
    }),
  );
  const ids = new Set<string>();
  let previous = 0;
  for (const [index, assignment] of applied.entries()) {
    if (
      !isEqual(assignment.binding, binding) ||
      assignment.sourceIndex !== inputs[index]?.sourceIndex ||
      assignment.destinationIndex <= previous ||
      ids.has(assignment.id)
    ) {
      return yield* makeZerospinError('selection-acknowledgement-mismatch');
    }
    ids.add(assignment.id);
    previous = assignment.destinationIndex;
  }
  return applied[applied.length - 1]!;
});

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

export function readSelectionAssignment(props: {
  db: IDb;
  binding: ISelectionBinding;
  sourceIndex: number;
}) {
  const { db, binding, sourceIndex: position } = props;
  return assignments(db)
    .where(and(subscriptionWhere(table, binding), eq(sourceIndex, position)))
    .get();
}

export function readSelectionAssignments(props: {
  db: IDb;
  binding: ISelectionBinding;
  through: number;
}) {
  const { db, binding, through } = props;
  const where = subscriptionWhere(table, binding);
  return assignments(db)
    .where(and(where, lte(sourceIndex, through)))
    .orderBy(asc(sourceIndex))
    .all();
}

// A Service source may first deliver its snapshot after catch-up captured
// its tip. Aggregate sources capture their baseline at enrollment instead.
export function readServiceSelectionAssignments(
  props: Parameters<typeof readSelectionAssignments>[0],
) {
  const { db, binding, through } = props;
  const covered = readSelectionAssignments({ db, binding, through });
  if (covered.length) return covered;
  return assignments(db)
    .where(subscriptionWhere(table, binding))
    .orderBy(asc(sourceIndex))
    .limit(1)
    .all();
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
      const prior = readSelectionAssignment({
        db: tx,
        binding,
        sourceIndex: input.sourceIndex,
      });
      if (prior) return prior;
    }
    if (previous?.sourceIndex !== input.previousSourceIndex) {
      return yield* makeZerospinError('selection-predecessor-mismatch');
    }
    return undefined;
  },
);
