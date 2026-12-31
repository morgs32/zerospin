import { CommandOutcomeSchema } from '@zerospin/core/contracts/CommandOutcomeSchema';
import {
  AdmittedAggregateSubscriptionCommandSchema,
  AdmittedServiceSubscriptionCommandSchema,
} from '@zerospin/core/contracts/subscriptionCommand';
import type { ISelectionBinding } from '@zerospin/core/models/selectionBinding';
import {
  makeZerospinError,
  mapParseError,
  type IAnyError,
  type IZerospinErrorJson,
} from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IEvaluatedAggregateCommand } from '../AggregateVersionChain/evaluatedAggregateCommand.js';
import type { IEvaluatedServiceCommand } from '../ServiceVersionChain/evaluatedServiceCommand.js';

export function selectionOutcomeError(error: IAnyError | IZerospinErrorJson) {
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

export const invalidSelectionEvidence = mapParseError({
  code: 'selection-outcome-mismatch',
  prefix: 'Invalid selection outcome evidence',
});

export const verifySelectionOutcome = Effect.fn('verifySelectionOutcome')(
  function* (props: {
    binding: ISelectionBinding;
    assignment: { id: string; sourceIndex: number };
    command: IEvaluatedAggregateCommand | IEvaluatedServiceCommand;
  }) {
    const { binding, assignment, command } = props;
    if (!command?.outcome) {
      return yield* makeZerospinError('selection-outcome-missing');
    }
    const {
      outcome: _local,
      operations: _operations,
      dispositionChainHash: _hash,
      ...input
    } = command;
    const schema =
      'aggregateIndex' in input
        ? AdmittedAggregateSubscriptionCommandSchema
        : AdmittedServiceSubscriptionCommandSchema;
    if (
      Schema.decodeUnknownResult(Schema.toType(schema))(input, {
        onExcessProperty: 'error',
      })._tag === 'Failure' ||
      command.origin !== 'subscription' ||
      command.id !== assignment.id ||
      command.contractVersion !== 1 ||
      command.sourceIndex !== assignment.sourceIndex ||
      command.payload.subscription !== binding.namespace ||
      command.commandName === 'endSubscription' ||
      ('aggregateIndex' in command
        ? command.publisherName !== binding.serviceName ||
          command.publisherVersion !== binding.serviceVersion
        : command.publisherName !== binding.aggregateName ||
          command.publisherVersion !== binding.aggregateVersion ||
          command.payload.sourceAggregateId !== binding.aggregateId)
    ) {
      return yield* makeZerospinError('selection-outcome-mismatch');
    }
    const outcome = yield* Schema.decodeUnknownEffect(
      Schema.toType(CommandOutcomeSchema),
    )(command.outcome, { onExcessProperty: 'error' }).pipe(
      invalidSelectionEvidence,
    );
    if (outcome._tag !== 'Success') {
      return yield* makeZerospinError('selection-outcome-failed');
    }
    if (
      outcome.success !== null ||
      !(command.admittedAt instanceof Date) ||
      command.admittedAt.getTime() !== outcome.finalizedAt.getTime()
    ) {
      return yield* makeZerospinError('selection-outcome-mismatch');
    }
    return command.commandName === 'startSubscription'
      ? ({ _tag: 'Initial' } as const)
      : ({
          _tag: 'Delta',
          previousSourceIndex: command.payload.previousSourceIndex,
        } as const);
  },
);
