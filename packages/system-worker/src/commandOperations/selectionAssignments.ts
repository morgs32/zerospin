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

// Other commands may interleave at the destination. Each assignment still
// advances beyond the publisher's prior acknowledgement and exactly matches
// the offered source prefix.
export const validateAdmittedSelectionPrefix = Effect.fn(
  'validateAdmittedSelectionPrefix',
)(function* (props: {
  binding: ISelectionBinding;
  inputs: readonly ISelectionInput[];
  reply: unknown;
  prior: {
    destinationIndex: number;
    commandIds: readonly (string | null)[];
  };
}) {
  const { binding, inputs, reply, prior } = props;
  const admitted = yield* Schema.decodeUnknownEffect(AdmittedAssignmentsSchema)(
    reply,
    { onExcessProperty: 'error' },
  ).pipe(
    mapParseError({
      code: 'selection-acknowledgement-invalid',
      prefix: 'Invalid admitted selection assignments',
    }),
  );
  const ids = new Set(prior.commandIds);
  let previous = prior.destinationIndex;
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

const streamAddressColumns = [
  'systemId',
  'aggregateName',
  'aggregateId',
  'serviceName',
  'actorName',
  'actorVersion',
  'namespace',
] as const;

// Commands own their inputs. This assignment evidence survives compaction so a retry can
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
          columns: [...streamAddressColumns, 'destinationIndex'],
        },
        {
          name: 'selection_assignment_source',
          columns: [...streamAddressColumns, 'inputTag', 'sourceIndex'],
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

type ISelectionAdmission = {
  db: IDb;
  binding: ISelectionBinding;
  input: ISelectionInput;
  streamWhere: ISelectionStreamWhere;
};

function hasExactBinding(
  row: { aggregateVersion: number; serviceVersion: number },
  binding: ISelectionBinding,
) {
  // The stream predicate already matched the addresses and Actor.
  return (
    row.aggregateVersion === binding.aggregateVersion &&
    row.serviceVersion === binding.serviceVersion
  );
}

// Search historical assignments before the current interval. Deltas advance
// strictly, and a successor starts at or after the materialization stop, so a
// delta never shares its source position with a delta from another interval.
export const findSelectionRetry = Effect.fn('findSelectionRetry')(function* (
  props: ISelectionAdmission,
) {
  const { db, binding, input, streamWhere } = props;
  const predecessor = commandPredecessor(input);
  const coordinate =
    input._tag === 'Delta'
      ? eq(sourceIndex, input.sourceIndex)
      : predecessor === null
        ? isNull(predecessorCommandId)
        : eq(predecessorCommandId, predecessor);
  const prior = db
    .select()
    .from(table)
    .where(
      and(streamWhere(table, binding), eq(inputTag, input._tag), coordinate),
    )
    .get();
  if (!prior) return undefined;
  if (!hasExactBinding(prior, binding)) {
    return yield* makeZerospinError('selection-binding-mismatch');
  }
  return {
    id: prior.id,
    sourceIndex: prior.sourceIndex,
    destinationIndex: prior.destinationIndex,
  };
});

// The latest end permits a successor start. A delta or end needs the
// binding fixed by the active start. The admitting Chain checks this inside
// the transaction that commits the new command and its assignment together.
export const validateSelectionPredecessor = Effect.fn(
  'validateSelectionPredecessor',
)(function* (props: ISelectionAdmission) {
  const { db, binding, input, streamWhere } = props;
  const where = streamWhere(table, binding);
  const current = db
    .select()
    .from(table)
    .where(where)
    .orderBy(desc(destinationIndex))
    .limit(1)
    .get();
  const mismatch = () => makeZerospinError('selection-predecessor-mismatch');
  if (input._tag === 'Initial') {
    const previousEnd = input.previousEndCommandId;
    if (!current && previousEnd === null) return;
    if (
      current?.inputTag === 'End' &&
      current.id === previousEnd &&
      input.sourceIndex >= current.sourceIndex
    ) {
      return;
    }
    return yield* mismatch();
  }
  if (!current || current.inputTag === 'End') return yield* mismatch();
  if (!hasExactBinding(current, binding)) {
    return yield* makeZerospinError('selection-binding-mismatch');
  }
  if (input._tag === 'Delta') {
    if (input.previousSourceIndex !== current.sourceIndex) {
      return yield* mismatch();
    }
    return;
  }
  const start =
    current.inputTag === 'Initial' ? current : latestTransition(db, where);
  if (
    start?.id !== input.startCommandId ||
    input.sourceIndex < current.sourceIndex
  ) {
    return yield* mismatch();
  }
});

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
