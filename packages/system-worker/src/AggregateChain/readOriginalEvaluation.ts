import { validOriginalAccess } from '@zerospin/core/actor/ActorAccessSchema';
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
} & (
  | { publisherVersion?: never; published?: never }
  | { publisherVersion: number; published: IEvaluatedAggregateCommand }
);

function admittedInput(
  evaluated: IEvaluatedAggregateCommand,
): IAdmittedAggregateCommand {
  const {
    operations: _operations,
    dispositionChainHash: _hash,
    ...admitted
  } = evaluated;
  if (admitted.origin === 'subscription') {
    const { outcome: _localOutcome, ...input } = admitted;
    return input;
  }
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
)(function* (props: {
  key: { systemId: string; aggregateName: string; aggregateId: string };
  evidence: ICommandEvidence;
}) {
  const { key, evidence } = props;
  const { command, publisherVersion, published } = evidence;
  if (command.origin === 'subscription') {
    return yield* makeZerospinError('aggregate-original-delivery-invalid');
  }
  const { aggregateIndex, aggregateVersion } = command;
  // A published original remains readable even if activating this release
  // would fail while evaluating a later position.
  if (
    published &&
    published.origin !== 'subscription' &&
    publisherVersion === aggregateVersion
  ) {
    return published;
  }
  // The addressed VersionRepo reads its pending publication first. A lost
  // acknowledgement can leave both a published row and a pending copy.
  const repo = yield* getAggregateVersionRepo({
    key: { ...key, aggregateVersion },
  });
  const reply = yield* Effect.promise(() =>
    repo.readEvaluatedCommand({ aggregateIndex, command }),
  ).pipe(Effect.flatMap(readRpcEnvelope));
  const original = yield* decodeEvaluation(reply);
  if (original.origin === 'subscription' || !validOriginalAccess(original)) {
    return yield* makeZerospinError('aggregate-evaluated-command-invalid');
  }
  const { outcome: recordedOutcome, ...input } = command;
  const {
    outcome: originalOutcome,
    operations: _ops,
    dispositionChainHash: _hash,
    ...originalInput
  } = original;
  if (
    !isEqual(originalInput, input) ||
    !isEqual(originalOutcome?.finalizedAt, recordedOutcome?.finalizedAt) ||
    (publisherVersion === undefined &&
      !isEqual(originalOutcome, recordedOutcome))
  ) {
    return yield* makeZerospinError('aggregate-command-identity-mismatch');
  }
  return original;
});

/** A published replay locates the admitted release, but its local result can differ. */
export const decodePublishedInput = Effect.fn(
  'AggregateChain.decodePublishedInput',
)(function* (props: {
  key: { systemId: string; aggregateName: string; aggregateId: string };
  aggregateIndex: number;
  publisherVersion: number;
  reply: unknown;
}) {
  const { key, aggregateIndex, publisherVersion, reply } = props;
  const published = yield* decodeEvaluation(reply);
  if (
    published.aggregateIndex !== aggregateIndex ||
    published.aggregateName !== key.aggregateName ||
    published.aggregateId !== key.aggregateId
  ) {
    return yield* makeZerospinError('aggregate-command-identity-mismatch');
  }
  if (
    published.origin !== 'subscription' &&
    published.aggregateVersion === publisherVersion &&
    !validOriginalAccess(published)
  ) {
    return yield* makeZerospinError('aggregate-evaluated-command-invalid');
  }
  return { command: admittedInput(published), publisherVersion, published };
});

/** Replay and admission recovery need only the original input and outcome. */
export const readOriginalInput = Effect.fn('AggregateChain.readOriginalInput')(
  function* (props: {
    key: { systemId: string; aggregateName: string; aggregateId: string };
    evidence: ICommandEvidence;
  }) {
    const { key, evidence } = props;
    const { command, publisherVersion } = evidence;
    if (
      command.origin === 'subscription' ||
      publisherVersion === undefined ||
      command.aggregateVersion === publisherVersion
    ) {
      return command;
    }
    return admittedInput(yield* readOriginalEvaluation({ key, evidence }));
  },
);
