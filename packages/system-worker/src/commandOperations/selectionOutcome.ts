import { CommandOutcomeSchema } from '@zerospin/core/contracts/CommandOutcomeSchema';
import type { ISelectionBinding } from '@zerospin/core/models/selectionBinding';
import {
  selectionCommandName,
  SelectionInputSchema,
} from '@zerospin/core/models/selectionInput';
import {
  makeZerospinError,
  mapParseError,
  type IAnyError,
  type IZerospinErrorJson,
} from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import type { IEvaluatedAggregateCommand } from '../AggregateVersionChain/evaluatedAggregateCommand.js';
import type { IEvaluatedServiceCommand } from '../ServiceVersionChain/evaluatedServiceCommand.js';

import { SelectionPayloadSchema } from './selectionDelivery.js';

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
    contractVersion: number;
    command: IEvaluatedAggregateCommand | IEvaluatedServiceCommand;
  }) {
    const { binding, assignment, command, contractVersion } = props;
    const { id, sourceIndex } = assignment;
    if (!command?.outcome) {
      return yield* makeZerospinError('selection-outcome-missing');
    }
    if (
      command.id !== id ||
      command.kind !== 'actor' ||
      command.origin !== 'selection' ||
      command.actorName !== 'system' ||
      command.commandName !== selectionCommandName(binding.namespace) ||
      command.contractVersion !== contractVersion ||
      command.sourceIndex !== sourceIndex
    ) {
      return yield* makeZerospinError('selection-outcome-mismatch');
    }
    const { binding: retained, input } = yield* Schema.decodeUnknownEffect(
      SelectionPayloadSchema,
    )(command.payload, { onExcessProperty: 'error' }).pipe(
      invalidSelectionEvidence,
    );
    if (
      !isEqual(retained, binding) ||
      !Schema.is(Schema.toType(SelectionInputSchema))(input) ||
      input.sourceIndex !== sourceIndex
    ) {
      return yield* makeZerospinError('selection-outcome-mismatch');
    }
    const outcome = yield* Schema.decodeUnknownEffect(
      Schema.toType(CommandOutcomeSchema),
    )(command.outcome).pipe(invalidSelectionEvidence);
    if (outcome._tag !== 'Success') {
      return yield* makeZerospinError('selection-outcome-failed');
    }
    return { input, actorVersion: command.actorVersion };
  },
);

export const verifySelectionOnService = Effect.fn('verifySelectionOnService')(
  function* (props: {
    binding: ISelectionBinding;
    assignment: { id: string; sourceIndex: number; destinationIndex: number };
    command: IEvaluatedServiceCommand;
  }) {
    const { binding, assignment, command } = props;
    if (
      command &&
      (command.serviceIndex !== assignment.destinationIndex ||
        command.serviceName !== binding.serviceName ||
        command.serviceVersion !== binding.serviceVersion)
    ) {
      return yield* makeZerospinError('selection-outcome-mismatch');
    }
    return yield* verifySelectionOutcome({
      binding,
      assignment,
      command,
      contractVersion: binding.serviceVersion,
    });
  },
);
