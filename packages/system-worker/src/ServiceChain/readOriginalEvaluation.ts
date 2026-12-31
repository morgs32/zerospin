import { validOriginalAccess } from '@zerospin/core/actor/ActorAccessSchema';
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
} & (
  | { publisherVersion?: never; published?: never }
  | { publisherVersion: number; published: IEvaluatedServiceCommand }
);

function admittedInput(
  evaluated: IEvaluatedServiceCommand,
): IServiceCommandOccurrence {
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
)(function* (props: {
  key: { systemId: string; serviceName: string };
  evidence: ICommandEvidence;
}) {
  const { key, evidence } = props;
  const { command, publisherVersion, published } = evidence;
  if (command.origin === 'subscription') {
    return yield* makeZerospinError('service-original-delivery-invalid');
  }
  const { serviceIndex, serviceVersion } = command;
  // A published original remains readable even if activating this release
  // would fail while evaluating a later position.
  if (
    published &&
    published.origin !== 'subscription' &&
    publisherVersion === serviceVersion
  ) {
    return published;
  }
  // The addressed VersionRepo reads its pending publication first. A lost
  // acknowledgement can leave both a published row and a pending copy.
  const repo = yield* getServiceVersionRepo({
    key: { ...key, serviceVersion },
  });
  const reply = yield* Effect.promise(() =>
    repo.readEvaluatedCommand({ serviceIndex, command }),
  ).pipe(Effect.flatMap(readRpcEnvelope));
  const original = yield* decodeEvaluation(reply);
  if (original.origin === 'subscription' || !validOriginalAccess(original)) {
    return yield* makeZerospinError('service-evaluated-command-invalid');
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
    return yield* makeZerospinError('service-command-identity-mismatch');
  }
  return original;
});

/** A published replay locates the admitted release, but its local result can differ. */
export const decodePublishedInput = Effect.fn(
  'ServiceChain.decodePublishedInput',
)(function* (props: {
  key: { systemId: string; serviceName: string };
  serviceIndex: number;
  publisherVersion: number;
  reply: unknown;
}) {
  const { key, serviceIndex, publisherVersion, reply } = props;
  const published = yield* decodeEvaluation(reply);
  if (
    published.serviceIndex !== serviceIndex ||
    published.serviceName !== key.serviceName
  ) {
    return yield* makeZerospinError('service-command-identity-mismatch');
  }
  if (
    published.origin !== 'subscription' &&
    published.serviceVersion === publisherVersion &&
    !validOriginalAccess(published)
  ) {
    return yield* makeZerospinError('service-evaluated-command-invalid');
  }
  return { command: admittedInput(published), publisherVersion, published };
});

/** Replay and admission recovery need only the original input and outcome. */
export const readOriginalInput = Effect.fn('ServiceChain.readOriginalInput')(
  function* (props: {
    key: { systemId: string; serviceName: string };
    evidence: ICommandEvidence;
  }) {
    const { key, evidence } = props;
    const { command, publisherVersion } = evidence;
    if (
      command.origin === 'subscription' ||
      publisherVersion === undefined ||
      command.serviceVersion === publisherVersion
    ) {
      return command;
    }
    return admittedInput(yield* readOriginalEvaluation({ key, evidence }));
  },
);
