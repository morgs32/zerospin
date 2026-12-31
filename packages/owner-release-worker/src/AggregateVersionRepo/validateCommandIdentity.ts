import { AdmittedAggregateCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import type { IAdmittedAggregateCommand } from '@zerospin/system-worker/AggregateChain/types';
import type { IEvaluatedAggregateCommand } from '@zerospin/system-worker/AggregateVersionChain/evaluatedAggregateCommand';
import { AggregateChains } from '@zerospin/system-worker/repoServices/AggregateChains';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import * as Struct from 'effect/Struct';
import { isEqual } from 'es-toolkit';

/** Use the admitted input when available; pushed replay and index-only reads must first consult the Chain. */
export const validateCommandIdentity = Effect.fn(
  'AggregateVersionRepo.validateCommandIdentity',
)(function* (
  admittedCommand: IAdmittedAggregateCommand | undefined,
  retained: IAdmittedAggregateCommand | IEvaluatedAggregateCommand,
  key: {
    systemId: string;
    aggregateId: string;
    aggregateName: string;
    aggregateVersion: number;
  },
) {
  const input =
    admittedCommand ??
    (yield* Effect.gen(function* () {
      const chain = yield* (yield* AggregateChains).getRepo({ key });
      return yield* Effect.promise(() =>
        chain.getAggregateCommand({ aggregateIndex: retained.aggregateIndex }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
    }));
  if (
    input === null ||
    (admittedCommand === undefined &&
      input.origin !== 'subscription' &&
      input.outcome === null) ||
    input.aggregateIndex !== retained.aggregateIndex ||
    input.aggregateName !== key.aggregateName ||
    input.aggregateId !== key.aggregateId
  ) {
    return yield* makeZerospinError('aggregate-command-identity-mismatch');
  }
  // Drop only release-local evaluation fields. Partial Actor facts or a
  // malformed declaration must never decode as another producer's command.
  const decode = Schema.decodeUnknownEffect(
    Schema.toType(AdmittedAggregateCommandSchema),
    { onExcessProperty: 'error' },
  );
  const originalRow = yield* decode(input).pipe(
    mapParseError({
      code: 'aggregate-command-identity-invalid',
      prefix: 'Invalid admitted command',
    }),
  );
  const deliveredRow = yield* decode(
    'operations' in retained && 'dispositionChainHash' in retained
      ? retained.origin === 'subscription'
        ? Struct.omit(retained, [
            'operations',
            'dispositionChainHash',
            'outcome',
          ])
        : Struct.omit(retained, ['operations', 'dispositionChainHash'])
      : retained,
  ).pipe(
    mapParseError({
      code: 'aggregate-command-row-invalid',
      prefix: 'Invalid delivered command',
    }),
  );
  if (
    originalRow.origin === 'subscription' ||
    deliveredRow.origin === 'subscription'
  ) {
    if (!isEqual(originalRow, deliveredRow)) {
      return yield* makeZerospinError('aggregate-command-identity-mismatch');
    }
    return input;
  }
  const {
    outcome: originalOutcome,
    actorAccess: originalAccess,
    ...original
  } = originalRow;
  const {
    outcome: deliveredOutcome,
    actorAccess: deliveredAccess,
    ...delivered
  } = deliveredRow;
  if (!isEqual(original, delivered)) {
    return yield* makeZerospinError('aggregate-command-identity-mismatch');
  }
  if (
    originalOutcome !== null &&
    deliveredOutcome !== null &&
    (!isEqual(originalAccess, deliveredAccess) ||
      !isEqual(originalOutcome.finalizedAt, deliveredOutcome.finalizedAt))
  ) {
    return yield* makeZerospinError('aggregate-command-identity-mismatch');
  }
  return input;
});
