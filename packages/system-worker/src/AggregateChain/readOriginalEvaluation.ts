import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import {
  EvaluatedAggregateCommandSchema,
  type IEvaluatedAggregateCommand,
} from '../AggregateVersionChain/evaluatedAggregateCommand.js';
import { getAggregateVersionRepo } from '../AggregateVersionRepo/getAggregateVersionRepo.js';

import type { IAdmittedAggregateCommand } from './types.js';

type ICommandEvidence = {
  command: IAdmittedAggregateCommand;
  publisherVersion?: number;
};

function admittedInput(
  evaluated: IEvaluatedAggregateCommand,
): IAdmittedAggregateCommand {
  const {
    operations: _operations,
    dispositionChainHash: _hash,
    ...admitted
  } = evaluated;
  return admitted;
}

const decodeEvaluation = (reply: unknown) =>
  Schema.decodeUnknownEffect(Schema.toType(EvaluatedAggregateCommandSchema))(
    reply,
    { onExcessProperty: 'error' },
  ).pipe(
    mapParseError({
      code: 'aggregate-evaluated-command-invalid',
      prefix: 'Invalid Aggregate evaluation',
    }),
  );

/** The Chain already holds the admitted input. Supply it to avoid a recursive
 * Chain lookup when the addressed release recovers pending or published output.
 */
export const readOriginalEvaluation = Effect.fn(
  'AggregateChain.readOriginalEvaluation',
)(function* (
  key: { systemId: string; aggregateName: string; aggregateId: string },
  evidence: ICommandEvidence,
) {
  const { command, publisherVersion } = evidence;
  const { aggregateIndex, aggregateVersion } = command;
  const repo = yield* getAggregateVersionRepo({
    key: { ...key, aggregateVersion },
  });
  const reply = yield* Effect.promise(() =>
    repo.readEvaluatedCommand({ aggregateIndex, command }),
  ).pipe(Effect.flatMap(readRpcEnvelope));
  const original = yield* decodeEvaluation(reply);
  const { outcome: recordedOutcome, ...input } = command;
  const { outcome: originalOutcome, ...originalInput } =
    admittedInput(original);
  if (
    !isEqual(originalInput, input) ||
    !isEqual(originalOutcome?.finalizedAt, recordedOutcome?.finalizedAt) ||
    ((publisherVersion === undefined ||
      publisherVersion === aggregateVersion) &&
      !isEqual(originalOutcome, recordedOutcome))
  ) {
    return yield* makeZerospinError('aggregate-command-identity-mismatch');
  }
  return original;
});

/** A published replay locates the admitted release, but its local result can differ. */
export const decodePublishedInput = Effect.fn(
  'AggregateChain.decodePublishedInput',
)(function* (
  key: { systemId: string; aggregateName: string; aggregateId: string },
  aggregateIndex: number,
  publisherVersion: number,
  reply: unknown,
) {
  const published = yield* decodeEvaluation(reply);
  if (
    published.aggregateIndex !== aggregateIndex ||
    published.aggregateName !== key.aggregateName ||
    published.aggregateId !== key.aggregateId
  ) {
    return yield* makeZerospinError('aggregate-command-identity-mismatch');
  }
  return { command: admittedInput(published), publisherVersion };
});

/** Replay and admission recovery need only the original input and outcome. */
export const readOriginalInput = Effect.fn('AggregateChain.readOriginalInput')(
  function* (
    key: { systemId: string; aggregateName: string; aggregateId: string },
    evidence: ICommandEvidence,
  ) {
    const { command, publisherVersion } = evidence;
    if (
      publisherVersion === undefined ||
      command.aggregateVersion === publisherVersion
    ) {
      return command;
    }
    return admittedInput(yield* readOriginalEvaluation(key, evidence));
  },
);
