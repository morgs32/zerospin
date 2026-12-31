import { AdmittedServiceCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { ServiceChains } from '@zerospin/system-worker/repoServices/ServiceChains';
import type { IServiceCommandOccurrence } from '@zerospin/system-worker/ServiceChain/types';
import type { IEvaluatedServiceCommand } from '@zerospin/system-worker/ServiceVersionChain/evaluatedServiceCommand';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import * as Struct from 'effect/Struct';
import { isEqual } from 'es-toolkit';

/** Use the admitted input when available; pushed replay and index-only reads must first consult the Chain. */
export const validateCommandIdentity = Effect.fn(
  'ServiceVersionRepo.validateCommandIdentity',
)(function* (
  admittedCommand: IServiceCommandOccurrence | undefined,
  retained: IServiceCommandOccurrence | IEvaluatedServiceCommand,
  key: {
    systemId: string;
    serviceName: string;
    serviceVersion: number;
  },
) {
  let input = admittedCommand;
  if (input === undefined) {
    const chain = yield* (yield* ServiceChains).getRepo({ key });
    const page = yield* Effect.promise(() =>
      chain.readReplayPage({
        afterIndex: retained.serviceIndex - 1,
        maxIndex: retained.serviceIndex,
      }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    input = page.rows[0];
  }
  if (
    input === undefined ||
    input.serviceIndex !== retained.serviceIndex ||
    input.serviceName !== key.serviceName
  ) {
    return yield* makeZerospinError('service-command-identity-mismatch');
  }
  // Drop only release-local evaluation fields. Partial Actor facts or a
  // malformed declaration must never decode as another producer's command.
  const decode = Schema.decodeUnknownEffect(
    Schema.toType(AdmittedServiceCommandSchema),
    { onExcessProperty: 'error' },
  );
  const originalRow = yield* decode(input).pipe(
    mapParseError({
      code: 'service-command-identity-invalid',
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
      code: 'service-command-row-invalid',
      prefix: 'Invalid delivered occurrence',
    }),
  );
  if (
    originalRow.origin === 'subscription' ||
    deliveredRow.origin === 'subscription'
  ) {
    if (!isEqual(originalRow, deliveredRow)) {
      return yield* makeZerospinError('service-command-identity-mismatch');
    }
    return;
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
    return yield* makeZerospinError('service-command-identity-mismatch');
  }
  if (
    originalOutcome !== null &&
    deliveredOutcome !== null &&
    (!isEqual(originalAccess, deliveredAccess) ||
      originalOutcome.finalizedAt.getTime() !==
        deliveredOutcome.finalizedAt.getTime() ||
      (originalAccess?._tag === 'ActorAccessDenied' &&
        !isEqual(originalOutcome, deliveredOutcome)))
  ) {
    return yield* makeZerospinError('service-command-identity-mismatch');
  }
});
