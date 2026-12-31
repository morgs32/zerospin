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
import * as Exit from 'effect/Exit';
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
const AdmittedAssignmentsSchema = Schema.NonEmptyArray(AssignmentSchema);

// Other Service commands may interleave, so destination positions must
// advance while source positions must match the offered prefix exactly.
export const validateAdmittedSelectionPrefix = Effect.fn(
  'validateAdmittedSelectionPrefix',
)(function* (props: {
  binding: ISelectionBinding;
  inputs: readonly ISelectionInput[];
  reply: unknown;
}) {
  const { binding, inputs, reply } = props;
  const admitted = yield* Schema.decodeUnknownEffect(AdmittedAssignmentsSchema)(
    reply,
    { onExcessProperty: 'error' },
  ).pipe(
    mapParseError({
      code: 'selection-acknowledgement-invalid',
      prefix: 'Invalid admitted selection assignments',
    }),
  );
  const ids = new Set<string>();
  let previous = 0;
  for (const [index, assignment] of admitted.entries()) {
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
  return admitted[admitted.length - 1]!;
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

/** Find the original assignment so the admitting Chain can verify the exact retry. */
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

const batchRefusals = new Set([
  'selection-binding-mismatch',
  'selection-initial-conflict',
  'selection-delta-conflict',
  'selection-predecessor-mismatch',
  'aggregate-admission-backlog-full',
  'service-admission-backlog-full',
]);

/** Reply with the durable prefix on refusal. A defect leaves the whole offer retryable. */
export function admitSelectionPrefix<A, E extends object, R>(
  inputs: readonly ISelectionInput[],
  admit: (input: ISelectionInput) => Effect.Effect<A, E, R>,
) {
  return Effect.gen(function* () {
    const admitted: A[] = [];
    for (const input of inputs) {
      const result = yield* Effect.exit(admit(input));
      if (Exit.isFailure(result)) {
        if (
          admitted.length === 0 ||
          !result.cause.reasons.every(
            reason =>
              reason._tag === 'Fail' &&
              'code' in reason.error &&
              typeof reason.error.code === 'string' &&
              batchRefusals.has(reason.error.code),
          )
        ) {
          return yield* Effect.failCause(result.cause);
        }
        break;
      }
      admitted.push(result.value);
    }
    return admitted;
  });
}
