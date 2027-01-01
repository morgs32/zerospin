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
import { and, asc, desc, eq, gte, isNull, lte, ne } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import {
  selectionBindingColumns,
  selectionBindingShape,
  type ISelectionStreamWhere,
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
        inputTag: primitives.enum({ values: ['Initial', 'Delta', 'End'] }),
        predecessorCommandId: primitives.id({
          abbreviation: 'cmd',
          nullable: true,
        }),
      },
      indexes: [
        {
          name: 'selection_assignment_order',
          columns: [...selectionBindingColumns, 'destinationIndex'],
        },
      ],
    }),
  },
});

const table = selectionAssignmentDbConfig.schema.selectionAssignments;
const { destinationIndex, sourceIndex, id, inputTag, predecessorCommandId } =
  table;

const positionColumns = { destinationIndex, sourceIndex, id };

function latestTransition(db: IDb, where: ReturnType<ISelectionStreamWhere>) {
  return db
    .select()
    .from(table)
    .where(and(where, ne(inputTag, 'Delta')))
    .orderBy(desc(destinationIndex))
    .limit(1)
    .get();
}

/** Readiness needs the active start and its covered deltas, even at a reused source index. */
export function readSelectionAssignments(props: {
  db: IDb;
  binding: ISelectionBinding;
  through: number;
  streamWhere: ISelectionStreamWhere;
}) {
  const { db, binding, through, streamWhere } = props;
  const where = streamWhere(table, binding);
  const transition = latestTransition(db, where);
  if (transition?.inputTag !== 'Initial') return [];
  return db
    .select(positionColumns)
    .from(table)
    .where(
      and(
        where,
        gte(destinationIndex, transition.destinationIndex),
        lte(sourceIndex, through),
      ),
    )
    .orderBy(asc(destinationIndex))
    .all();
}

function commandPredecessor(input: ISelectionInput) {
  if (input._tag === 'Initial') return input.previousEndCommandId;
  if (input._tag === 'End') return input.startCommandId;
  return null;
}

export function recordSelectionAssignment(props: {
  tx: ITx;
  assignment: typeof AssignmentSchema.Type;
  input: ISelectionInput;
}) {
  const {
    tx,
    assignment: { binding, ...position },
    input,
  } = props;
  tx.insert(table)
    .values({
      ...binding,
      ...position,
      inputTag: input._tag,
      predecessorCommandId: commandPredecessor(input),
    })
    .run();
}

/*
 * 1. Find the original assignment before checking the active interval.
 * 2. Use the current interval and latest source position to admit a new update.
 */
export const readSelectionPosition = Effect.fn('readSelectionPosition')(
  function* (props: {
    tx: ITx;
    binding: ISelectionBinding;
    input: ISelectionInput;
    streamWhere: ISelectionStreamWhere;
  }) {
    const { tx, binding, input, streamWhere } = props;
    const where = streamWhere(table, binding);
    const predecessor = commandPredecessor(input);

    // 1 — A delayed request can still recover its original assignment, but
    // the same position can represent a start, an end and a distinct start.
    // Deltas advance strictly and the next interval starts at or after the
    // stop, so each delta's source position is unique within this stream.
    const prior = tx
      .select()
      .from(table)
      .where(
        and(
          where,
          eq(inputTag, input._tag),
          input._tag === 'Delta'
            ? eq(sourceIndex, input.sourceIndex)
            : predecessor === null
              ? isNull(predecessorCommandId)
              : eq(predecessorCommandId, predecessor),
        ),
      )
      .get();
    if (prior) {
      if (
        prior.aggregateVersion !== binding.aggregateVersion ||
        prior.serviceVersion !== binding.serviceVersion
      ) {
        return yield* makeZerospinError('selection-binding-mismatch');
      }
      return {
        id: prior.id,
        sourceIndex: prior.sourceIndex,
        destinationIndex: prior.destinationIndex,
      };
    }

    // 2 — Only the latest end permits a fresh start. An end or delta needs
    // the binding fixed by the active start. Both the command and this
    // evidence commit in the same synchronous Chain transaction.
    const transition = latestTransition(tx, where);
    if (input._tag === 'Initial') {
      if (
        transition === undefined
          ? predecessor === null
          : transition.inputTag === 'End' &&
            transition.id === predecessor &&
            input.sourceIndex >= transition.sourceIndex
      )
        return undefined;
      return yield* makeZerospinError('selection-predecessor-mismatch');
    }
    if (transition?.inputTag !== 'Initial') {
      return yield* makeZerospinError('selection-predecessor-mismatch');
    }
    if (
      transition.aggregateVersion !== binding.aggregateVersion ||
      transition.serviceVersion !== binding.serviceVersion
    ) {
      return yield* makeZerospinError('selection-binding-mismatch');
    }
    const previous = tx
      .select(positionColumns)
      .from(table)
      .where(where)
      .orderBy(desc(destinationIndex))
      .limit(1)
      .get();
    if (
      previous !== undefined &&
      (input._tag === 'End'
        ? transition.id === predecessor &&
          input.sourceIndex >= previous.sourceIndex
        : input.previousSourceIndex === previous.sourceIndex)
    )
      return undefined;
    return yield* makeZerospinError('selection-predecessor-mismatch');
  },
);

const batchRefusals = new Set([
  'selection-binding-mismatch',
  'selection-initial-conflict',
  'selection-delta-conflict',
  'selection-end-conflict',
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
