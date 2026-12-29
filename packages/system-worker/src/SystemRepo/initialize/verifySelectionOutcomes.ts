import { CommandOutcomeSchema } from '@zerospin/core/contracts/CommandOutcomeSchema';
import type { ISelectionBinding } from '@zerospin/core/models/selectionBinding';
import {
  selectionCommandName,
  SelectionInputSchema,
  SelectionPositionSchema,
} from '@zerospin/core/models/selectionInput';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import {
  makeZerospinError,
  mapParseError,
  type IAnyError,
  type IZerospinErrorJson,
} from '@zerospin/error';
import { makeAbbreviationIdSchema } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual, pick } from 'es-toolkit';

import { getAggregateChain } from '../../AggregateChain/getAggregateChain.js';
import type { IEvaluatedAggregateCommand } from '../../AggregateVersionChain/evaluatedAggregateCommand.js';
import { getAggregateVersionRepo } from '../../AggregateVersionRepo/getAggregateVersionRepo.js';
import { SelectionPayloadSchema } from '../../commandOperations/selectionDelivery.js';
import { getServiceChain } from '../../ServiceChain/getServiceChain.js';
import type { IEvaluatedServiceCommand } from '../../ServiceVersionChain/evaluatedServiceCommand.js';
import { getServiceVersionRepo } from '../../ServiceVersionRepo/getServiceVersionRepo.js';

type ISelectionWait = { binding: ISelectionBinding; through: number };
const Assignments = Schema.Array(
  Schema.Struct({
    id: makeAbbreviationIdSchema('cmd'),
    sourceIndex: SelectionPositionSchema,
    destinationIndex: Schema.Int.check(Schema.isGreaterThan(0)),
  }),
);
const invalidEvidence = mapParseError({
  code: 'selection-outcome-mismatch',
  prefix: 'Invalid selection outcome evidence',
});

function selectionOutcomeError(error: IAnyError | IZerospinErrorJson) {
  if (
    error.code === 'aggregate-committed-result-missing' ||
    error.code === 'service-committed-result-missing'
  ) {
    return makeZerospinError('selection-outcome-missing');
  }
  if (
    error.code === 'aggregate-command-identity-mismatch' ||
    error.code === 'service-command-identity-mismatch'
  ) {
    return makeZerospinError('selection-outcome-mismatch');
  }
  return error;
}

// Catch-up returns a selection tip, so a delta must match that exact position.
// The first durable snapshot alone can supersede the captured tip.
const verifySelectionOutcomes = Effect.fn('SystemRepo.verifySelectionOutcomes')(
  function* (
    props: ISelectionWait & {
      contractVersion: number;
      assignments: unknown;
      read: (
        index: number,
      ) => Effect.Effect<
        IEvaluatedAggregateCommand | IEvaluatedServiceCommand,
        IAnyError | IZerospinErrorJson
      >;
    },
  ) {
    const { binding, through, assignments, read } = props;
    const covered =
      yield* Schema.decodeUnknownEffect(Assignments)(assignments).pipe(
        invalidEvidence,
      );
    const last = covered.at(-1);
    if (!last || last.sourceIndex < through) {
      return yield* makeZerospinError('selection-outcome-missing');
    }
    if (last.sourceIndex > through && covered.length !== 1) {
      return yield* makeZerospinError('selection-outcome-mismatch');
    }
    let previous: (typeof covered)[number] | undefined;
    for (const assignment of covered) {
      const { destinationIndex, sourceIndex, id } = assignment;
      if (previous && previous.destinationIndex >= destinationIndex) {
        return yield* makeZerospinError('selection-outcome-mismatch');
      }
      const command = yield* read(destinationIndex).pipe(
        Effect.mapError(selectionOutcomeError),
      );
      if (!command?.outcome) {
        return yield* makeZerospinError('selection-outcome-missing');
      }
      if (
        command.id !== id ||
        command.kind !== 'actor' ||
        command.origin !== 'selection' ||
        command.actorName !== 'system' ||
        command.commandName !== selectionCommandName(binding.namespace) ||
        command.contractVersion !== props.contractVersion ||
        command.sourceIndex !== sourceIndex
      ) {
        return yield* makeZerospinError('selection-outcome-mismatch');
      }
      const { binding: retained, input } = yield* Schema.decodeUnknownEffect(
        SelectionPayloadSchema,
      )(command.payload, { onExcessProperty: 'error' }).pipe(invalidEvidence);
      if (
        !isEqual(retained, binding) ||
        !Schema.is(Schema.toType(SelectionInputSchema))(input) ||
        input.sourceIndex !== sourceIndex
      ) {
        return yield* makeZerospinError('selection-outcome-mismatch');
      }
      if (
        input._tag === 'Initial'
          ? previous !== undefined
          : input.previousSourceIndex !== previous?.sourceIndex
      ) {
        return yield* makeZerospinError('selection-outcome-missing');
      }
      const outcome = yield* Schema.decodeUnknownEffect(
        Schema.toType(CommandOutcomeSchema),
      )(command.outcome).pipe(invalidEvidence);
      if (outcome.result._tag !== 'Success') {
        return yield* makeZerospinError('selection-outcome-failed');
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
    binding,
    through,
    contractVersion: binding.serviceVersion,
    assignments,
    read: Effect.fn('SystemRepo.readServiceSelectionOutcome')(function* (
      serviceIndex: number,
    ) {
      yield* Effect.promise(() =>
        chain.executeCommandsThrough(serviceIndex),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      yield* Effect.promise(() => repo.catchupCommands(serviceIndex)).pipe(
        Effect.flatMap(readRpcEnvelope),
      );
      const command = yield* Effect.promise(() =>
        repo.readEvaluatedCommand({ serviceIndex }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      if (
        command &&
        (command.serviceIndex !== serviceIndex ||
          command.serviceName !== key.serviceName ||
          command.serviceVersion !== key.serviceVersion)
      ) {
        return yield* makeZerospinError('selection-outcome-mismatch');
      }
      return command;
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
    binding,
    through,
    contractVersion: binding.aggregateVersion,
    assignments,
    read: Effect.fn('SystemRepo.readAggregateSelectionOutcome')(function* (
      aggregateIndex: number,
    ) {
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
      return command;
    }),
  });
});
