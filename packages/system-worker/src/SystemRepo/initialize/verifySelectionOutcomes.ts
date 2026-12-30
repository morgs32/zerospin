import type { ISelectionBinding } from '@zerospin/core/models/selectionBinding';
import { SelectionPositionSchema } from '@zerospin/core/models/selectionInput';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import {
  makeZerospinError,
  type IAnyError,
  type IZerospinErrorJson,
} from '@zerospin/error';
import { makeAbbreviationIdSchema } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual, pick } from 'es-toolkit';

import { getAggregateChain } from '../../AggregateChain/getAggregateChain.js';
import { getAggregateVersionRepo } from '../../AggregateVersionRepo/getAggregateVersionRepo.js';
import {
  invalidSelectionEvidence,
  selectionOutcomeError,
  verifySelectionOnService,
  verifySelectionOutcome,
} from '../../commandOperations/selectionOutcome.js';
import { getServiceChain } from '../../ServiceChain/getServiceChain.js';
import { getServiceVersionRepo } from '../../ServiceVersionRepo/getServiceVersionRepo.js';

type ISelectionWait = { binding: ISelectionBinding; through: number };
const Assignments = Schema.Array(
  Schema.Struct({
    id: makeAbbreviationIdSchema('cmd'),
    sourceIndex: SelectionPositionSchema,
    destinationIndex: Schema.Int.check(Schema.isGreaterThan(0)),
  }),
);
type IAssignment = (typeof Assignments.Type)[number];

// Catch-up returns a selection tip, so a delta must match that exact position.
// Only a Service source can supply a later initial snapshot.
const verifySelectionOutcomes = Effect.fn('SystemRepo.verifySelectionOutcomes')(
  function* (props: {
    through: number;
    assignments: unknown;
    allowLaterInitial?: true;
    read: (
      assignment: IAssignment,
    ) => Effect.Effect<
      Effect.Success<ReturnType<typeof verifySelectionOutcome>>,
      IAnyError | IZerospinErrorJson
    >;
  }) {
    const { through, assignments, read, allowLaterInitial } = props;
    const covered = yield* Schema.decodeUnknownEffect(Assignments)(
      assignments,
    ).pipe(invalidSelectionEvidence);
    const last = covered.at(-1);
    if (!last || last.sourceIndex < through) {
      return yield* makeZerospinError('selection-outcome-missing');
    }
    if (
      last.sourceIndex > through &&
      (!allowLaterInitial || covered.length !== 1)
    ) {
      return yield* makeZerospinError('selection-outcome-mismatch');
    }
    let previous: IAssignment | undefined;
    for (const assignment of covered) {
      const { destinationIndex } = assignment;
      if (previous && previous.destinationIndex >= destinationIndex) {
        return yield* makeZerospinError('selection-outcome-mismatch');
      }
      const { input } = yield* read(assignment).pipe(
        Effect.mapError(selectionOutcomeError),
      );
      if (
        input._tag === 'Initial'
          ? previous !== undefined
          : input.previousSourceIndex !== previous?.sourceIndex
      ) {
        return yield* makeZerospinError('selection-outcome-missing');
      }
      previous = assignment;
    }
  },
);

export const verifyAggregateSelection = Effect.fn(
  'SystemRepo.verifyAggregateSelection',
)(function* (
  props: ISelectionWait & { serviceVersion?: number },
): Effect.fn.Return<void, IAnyError | IZerospinErrorJson> {
  const { binding, through, serviceVersion = binding.serviceVersion } = props;
  const source = pick(binding, [
    'systemId',
    'aggregateName',
    'aggregateVersion',
    'aggregateId',
  ]);
  const key = pick(binding, ['systemId', 'serviceName', 'serviceVersion']);
  const chain = yield* getServiceChain({ key });
  const assignments = yield* Effect.promise(() =>
    chain.getAggregateSelectionAssignments({ source, binding, through }),
  ).pipe(Effect.flatMap(readRpcEnvelope));
  const successor =
    serviceVersion === binding.serviceVersion
      ? undefined
      : yield* getServiceVersionRepo({ key: { ...key, serviceVersion } });
  yield* verifySelectionOutcomes({
    through,
    assignments,
    read: Effect.fn('SystemRepo.readServiceSelectionOutcome')(function* (
      assignment: IAssignment,
    ) {
      const serviceIndex = assignment.destinationIndex;
      const command = yield* Effect.promise(() =>
        chain.executeCommand({ serviceIndex }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      const original = yield* verifySelectionOnService({
        binding,
        assignment,
        command,
      });
      if (!successor) return original;

      // A successor records its own outcome for the same admitted input.
      // Its successful replay cannot replace a failed original.
      yield* Effect.promise(() => successor.catchupCommands(serviceIndex)).pipe(
        Effect.flatMap(readRpcEnvelope),
      );
      const replay = yield* Effect.promise(() =>
        successor.readEvaluatedCommand({ serviceIndex }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      const inherited = yield* verifySelectionOnService({
        binding,
        assignment,
        command: replay,
      });
      if (!isEqual(inherited, original)) {
        return yield* makeZerospinError('selection-outcome-mismatch');
      }
      return original;
    }),
  });
});

export const verifyServiceSelection = Effect.fn(
  'SystemRepo.verifyServiceSelection',
)(function* (
  props: ISelectionWait & { aggregateVersion?: number },
): Effect.fn.Return<void, IAnyError | IZerospinErrorJson> {
  const {
    binding,
    through,
    aggregateVersion = binding.aggregateVersion,
  } = props;
  const source = pick(binding, ['systemId', 'serviceName', 'serviceVersion']);
  const key = pick(binding, [
    'systemId',
    'aggregateName',
    'aggregateVersion',
    'aggregateId',
  ]);
  const chain = yield* getAggregateChain({ key });
  const assignments = yield* Effect.promise(() =>
    chain.getServiceSelectionAssignments({ source, binding, through }),
  ).pipe(Effect.flatMap(readRpcEnvelope));
  const repo = yield* getAggregateVersionRepo({
    key: { ...key, aggregateVersion },
  });
  yield* verifySelectionOutcomes({
    through,
    assignments,
    allowLaterInitial: true,
    read: Effect.fn('SystemRepo.readAggregateSelectionOutcome')(function* (
      assignment: IAssignment,
    ) {
      const aggregateIndex = assignment.destinationIndex;
      yield* Effect.promise(() =>
        chain.executeCommandsThrough(aggregateIndex),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      yield* Effect.promise(() => repo.catchupCommands(aggregateIndex)).pipe(
        Effect.flatMap(readRpcEnvelope),
      );
      const command = yield* Effect.promise(() =>
        repo.readEvaluatedCommand({ aggregateIndex }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      if (
        command &&
        (command.aggregateIndex !== aggregateIndex ||
          command.aggregateName !== key.aggregateName ||
          command.aggregateVersion !== key.aggregateVersion ||
          command.aggregateId !== key.aggregateId)
      ) {
        return yield* makeZerospinError('selection-outcome-mismatch');
      }
      return yield* verifySelectionOutcome({
        binding,
        assignment,
        command,
        contractVersion: binding.aggregateVersion,
      });
    }),
  });
});
