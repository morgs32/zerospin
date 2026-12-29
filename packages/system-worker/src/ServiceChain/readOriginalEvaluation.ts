import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import {
  EvaluatedServiceCommandSchema,
  type IEvaluatedServiceCommand,
} from '../ServiceVersionChain/evaluatedServiceCommand.js';
import { getServiceVersionRepo } from '../ServiceVersionRepo/getServiceVersionRepo.js';

import type { IServiceCommandOccurrence } from './types.js';

type ICommandEvidence = {
  command: IServiceCommandOccurrence;
  publisherVersion?: number;
};

function admittedInput(
  evaluated: IEvaluatedServiceCommand,
): IServiceCommandOccurrence {
  const {
    operations: _operations,
    dispositionChainHash: _hash,
    ...admitted
  } = evaluated;
  return admitted;
}

const decodeEvaluation = (reply: unknown) =>
  Schema.decodeUnknownEffect(Schema.toType(EvaluatedServiceCommandSchema))(
    reply,
    { onExcessProperty: 'error' },
  ).pipe(
    mapParseError({
      code: 'service-evaluated-command-invalid',
      prefix: 'Invalid Service evaluation',
    }),
  );

/** The Chain already holds the admitted input. Supply it to avoid a recursive
 * Chain lookup when the addressed release recovers pending or published output.
 */
export const readOriginalEvaluation = Effect.fn(
  'ServiceChain.readOriginalEvaluation',
)(function* (
  key: { systemId: string; serviceName: string },
  evidence: ICommandEvidence,
) {
  const { command, publisherVersion } = evidence;
  const { serviceIndex, serviceVersion } = command;
  const repo = yield* getServiceVersionRepo({
    key: { ...key, serviceVersion },
  });
  const reply = yield* Effect.promise(() =>
    repo.readEvaluatedCommand({ serviceIndex, command }),
  ).pipe(Effect.flatMap(readRpcEnvelope));
  const original = yield* decodeEvaluation(reply);
  const { outcome: recordedOutcome, ...input } = command;
  const { outcome: originalOutcome, ...originalInput } =
    admittedInput(original);
  if (
    !isEqual(originalInput, input) ||
    !isEqual(originalOutcome?.finalizedAt, recordedOutcome?.finalizedAt) ||
    ((publisherVersion === undefined || publisherVersion === serviceVersion) &&
      !isEqual(originalOutcome, recordedOutcome))
  ) {
    return yield* makeZerospinError('service-command-identity-mismatch');
  }
  return original;
});

/** A published replay locates the admitted release, but its local result can differ. */
export const decodePublishedInput = Effect.fn(
  'ServiceChain.decodePublishedInput',
)(function* (
  key: { systemId: string; serviceName: string },
  serviceIndex: number,
  publisherVersion: number,
  reply: unknown,
) {
  const published = yield* decodeEvaluation(reply);
  if (
    published.serviceIndex !== serviceIndex ||
    published.serviceName !== key.serviceName
  ) {
    return yield* makeZerospinError('service-command-identity-mismatch');
  }
  return { command: admittedInput(published), publisherVersion };
});

/** Replay and admission recovery need only the original input and outcome. */
export const readOriginalInput = Effect.fn('ServiceChain.readOriginalInput')(
  function* (
    key: { systemId: string; serviceName: string },
    evidence: ICommandEvidence,
  ) {
    const { command, publisherVersion } = evidence;
    if (
      publisherVersion === undefined ||
      command.serviceVersion === publisherVersion
    ) {
      return command;
    }
    return admittedInput(yield* readOriginalEvaluation(key, evidence));
  },
);
