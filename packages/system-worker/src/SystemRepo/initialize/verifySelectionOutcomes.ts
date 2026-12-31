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
import { pick } from 'es-toolkit';

import { getAggregateChain } from '../../AggregateChain/getAggregateChain.js';
import { getAggregateVersionRepo } from '../../AggregateVersionRepo/getAggregateVersionRepo.js';
import {
  invalidSelectionEvidence,
  selectionOutcomeError,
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

// Publisher catch-up proves materialization coverage with the last required
// selected position (or a newer frozen start). The Chain must contain that
// exact assignment and the complete predecessor path to its start.
const verifySelectionOutcomes = Effect.fn('SystemRepo.verifySelectionOutcomes')(
  function* (props: {
    through: number;
    assignments: unknown;
    read: (
      assignment: IAssignment,
    ) => Effect.Effect<
      Effect.Success<ReturnType<typeof verifySelectionOutcome>>,
      IAnyError | IZerospinErrorJson
    >;
  }) {
    const { through, assignments, read } = props;
    const covered = yield* Schema.decodeUnknownEffect(Assignments)(
      assignments,
    ).pipe(invalidSelectionEvidence);
    const last = covered.at(-1);
    if (!last || last.sourceIndex < through) {
      return yield* makeZerospinError('selection-outcome-missing');
    }
    if (last.sourceIndex > through) {
      return yield* makeZerospinError('selection-outcome-mismatch');
    }
    let previous: IAssignment | undefined;
    for (const assignment of covered) {
      const { destinationIndex } = assignment;
      if (previous && previous.destinationIndex >= destinationIndex) {
        return yield* makeZerospinError('selection-outcome-mismatch');
      }
      const input = yield* read(assignment).pipe(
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
  const repo = yield* getServiceVersionRepo({
    key: { ...key, serviceVersion },
  });
  yield* verifySelectionOutcomes({
    through,
    assignments,
    read: Effect.fn('SystemRepo.readServiceSelectionOutcome')(function* (
      assignment: IAssignment,
    ) {
      const serviceIndex = assignment.destinationIndex;
      const read = Effect.promise(() =>
        repo.readEvaluatedCommand({ serviceIndex }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      // A retained evaluation already proves application on this release.
      // If it is missing, execute and replay only through the assigned position.
      const command = yield* read.pipe(
        Effect.catchIf(
          error => error.code === 'service-committed-result-missing',
          () =>
            Effect.gen(function* () {
              yield* Effect.promise(() =>
                chain.executeCommandsThrough(serviceIndex),
              ).pipe(Effect.flatMap(readRpcEnvelope));
              yield* Effect.promise(() =>
                repo.catchupCommands(serviceIndex),
              ).pipe(Effect.flatMap(readRpcEnvelope));
              return yield* read;
            }),
        ),
      );
      if (
        command &&
        (command.serviceIndex !== serviceIndex ||
          command.serviceName !== key.serviceName)
      ) {
        return yield* makeZerospinError('selection-outcome-mismatch');
      }
      return yield* verifySelectionOutcome({ binding, assignment, command });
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
    read: Effect.fn('SystemRepo.readAggregateSelectionOutcome')(function* (
      assignment: IAssignment,
    ) {
      const aggregateIndex = assignment.destinationIndex;
      const read = Effect.promise(() =>
        repo.readEvaluatedCommand({ aggregateIndex }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      // A retained evaluation already proves application on this release.
      // If it is missing, execute and replay only through the assigned position.
      const command = yield* read.pipe(
        Effect.catchIf(
          error => error.code === 'aggregate-committed-result-missing',
          () =>
            Effect.gen(function* () {
              yield* Effect.promise(() =>
                chain.executeCommandsThrough(aggregateIndex),
              ).pipe(Effect.flatMap(readRpcEnvelope));
              yield* Effect.promise(() =>
                repo.catchupCommands(aggregateIndex),
              ).pipe(Effect.flatMap(readRpcEnvelope));
              return yield* read;
            }),
        ),
      );
      if (
        command &&
        (command.aggregateIndex !== aggregateIndex ||
          command.aggregateName !== key.aggregateName ||
          command.aggregateId !== key.aggregateId)
      ) {
        return yield* makeZerospinError('selection-outcome-mismatch');
      }
      return yield* verifySelectionOutcome({
        binding,
        assignment,
        command,
      });
    }),
  });
});
