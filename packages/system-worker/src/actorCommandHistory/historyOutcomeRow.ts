import {
  AggregateHistoryCommandSchema,
  ServiceHistoryCommandSchema,
} from '@zerospin/core/commandHistory/CommandHistorySchema';
import {
  decodeCommandOutcomeColumns,
  encodeCommandOutcomeColumns,
  type ICommandOutcomeColumns,
} from '@zerospin/core/contracts/commandOutcomeColumns';
import type { ICommandOutcome } from '@zerospin/core/contracts/CommandOutcomeSchema';
import { makeZerospinError } from '@zerospin/error';
import * as Schema from 'effect/Schema';
import * as Struct from 'effect/Struct';

export const aggregateHistoryCommandFields = Schema.Struct(
  Struct.omit(AggregateHistoryCommandSchema.fields, ['outcome']),
);
export const serviceHistoryCommandFields = Schema.Struct(
  Struct.omit(ServiceHistoryCommandSchema.fields, ['outcome']),
);

export function encodeHistoryOutcomeRow<
  COMMAND extends { outcome: ICommandOutcome & { phase: 'execution' } },
  ROW extends object,
>(row: ROW & { command: COMMAND }) {
  const { command, ...fields } = row;
  const { outcome, ...submitted } = command;
  const { phase: _phase, ...execution } = outcome;
  return {
    ...fields,
    command: submitted,
    ...encodeCommandOutcomeColumns(execution),
  };
}

export function restoreHistoryOutcomeRow<
  COMMAND,
  ROW extends ICommandOutcomeColumns,
>(row: ROW & { command: COMMAND }) {
  const { command, disposition, result, finalizedAt, ...fields } = row;
  const outcome = decodeCommandOutcomeColumns({
    disposition,
    result,
    finalizedAt,
  });
  if (outcome === null) {
    throw makeZerospinError('actor-command-outcome-missing');
  }
  return {
    ...fields,
    command: {
      ...command,
      outcome: { ...outcome, phase: 'execution' as const },
    },
  };
}
