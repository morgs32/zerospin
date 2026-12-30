import { CommandSettlementSchema } from '@zerospin/core/contracts/buildCommandContinuation';
import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { getEmittingSystemSpec } from '../ownerOperations/getEmittingSystemSpec.js';

import { checkCommandSettlement } from './checkCommandSettlement.js';
import type { ICommandDelivery } from './makeCommandDeliveryQueue.js';

const FrozenInput = Schema.fromJsonString(
  Schema.Struct({
    payload: Schema.JsonObject,
    outcome: CommandSettlementSchema,
  }),
);

export type IPreparedContinuation = Effect.Success<
  ReturnType<typeof prepareCommandContinuation>
>;

function recordedCommandAddress(
  recorded: ICommandDelivery['command'],
): IOwnerRelease {
  return recorded.type === 'aggregate'
    ? {
        aggregateName: recorded.command.aggregateName,
        aggregateVersion: recorded.command.aggregateVersion,
      }
    : {
        serviceName: recorded.command.serviceName,
        serviceVersion: recorded.command.serviceVersion,
      };
}

/** Only the exact operation in the emitting release may issue the child. */
export const verifyCommandDeliveryOperation = Effect.fn(
  'verifyCommandDeliveryOperation',
)(function* (props: { release: IOwnerRelease; delivery: ICommandDelivery }) {
  const { release, delivery } = props;
  const { command: recorded, continuation } = delivery;
  const binding = recorded.continuation;
  if (binding === undefined && continuation === null) return;
  if (binding === undefined || continuation === null) {
    return yield* makeZerospinError('command-continuation-unregistered');
  }
  const destinationName =
    recorded.type === 'aggregate'
      ? recorded.command.aggregateName
      : recorded.command.serviceName;
  const destinationVersion =
    recorded.type === 'aggregate'
      ? recorded.command.aggregateVersion
      : recorded.command.serviceVersion;
  const spec = yield* getEmittingSystemSpec(release);
  const owner =
    'aggregateName' in release
      ? spec.aggregates[release.aggregateName]
      : spec.services[release.serviceName];
  const version =
    'aggregateVersion' in release
      ? release.aggregateVersion
      : release.serviceVersion;
  const source = owner?.releases[version];
  const { commandName, extension, operationKey } = binding.declaration;
  const parentVersion = source?.contracts[commandName];
  if (parentVersion === undefined) {
    return yield* makeZerospinError('command-continuation-unregistered');
  }
  const sourceExtension = source?.extensions?.[commandName];
  const operations = extension
    ? sourceExtension?.commandOperations
    : owner?.contractVersions[commandName]?.[parentVersion]?.commandOperations;
  const operation =
    operations && Object.hasOwn(operations, operationKey)
      ? operations[operationKey]
      : undefined;
  const contract =
    owner?.contractVersions[continuation.commandName]?.[continuation.version];
  if (
    binding.ownerVersion !== version ||
    (extension && sourceExtension?.sourceVersion !== parentVersion) ||
    source?.contracts[continuation.commandName] !== continuation.version ||
    contract?.continues?.operationName !== 'command' ||
    contract.continues.contractName !== recorded.command.commandName ||
    contract.continues.contractVersion !== recorded.command.contractVersion ||
    operation?.operationName !== 'command' ||
    operation.family !== recorded.type ||
    operation.destinationName !== destinationName ||
    operation.destinationVersion !== destinationVersion ||
    operation.contractName !== recorded.command.commandName ||
    operation.contractVersion !== recorded.command.contractVersion ||
    !isEqual(
      operation.payloadJsonSchema,
      contract.continues.payloadJsonSchema,
    ) ||
    !isEqual(operation.continuation, continuation)
  ) {
    return yield* makeZerospinError('command-continuation-unregistered');
  }
});

/** Check the original result with the codec pinned to the recorded operation. */
export const prepareCommandContinuation = Effect.fn(
  'prepareCommandContinuation',
)(function* (props: {
  release: IOwnerRelease;
  delivery: ICommandDelivery;
  destinationIndex?: number | undefined;
}) {
  const { release, delivery } = props;
  const { command: recorded, continuation, destinationOutcome } = delivery;
  const binding = recorded.continuation;
  if (destinationOutcome === null) {
    return yield* makeZerospinError('command-continuation-unregistered');
  }
  const input = { recorded, outcome: destinationOutcome };
  if (binding === undefined || continuation === null) {
    if (
      (yield* checkCommandSettlement(
        recordedCommandAddress(recorded),
        input,
        props.destinationIndex,
      )) !== null
    ) {
      return yield* makeZerospinError('command-continuation-unregistered');
    }
    return null;
  }

  const encoded = yield* checkCommandSettlement(
    release,
    input,
    delivery.sourceIndex,
  );
  if (
    encoded?.commandName !== continuation.commandName ||
    encoded.contractVersion !== continuation.version
  ) {
    return yield* makeZerospinError('command-continuation-unregistered');
  }
  // The release may decode transformations, but it must return the exact original wire values.
  const { payload, frozen } = yield* Effect.all({
    payload: Schema.decodeEffect(Schema.fromJsonString(Schema.JsonObject))(
      recorded.command.payload,
    ),
    frozen: Schema.decodeEffect(FrozenInput)(encoded.payload, {
      onExcessProperty: 'error',
    }),
  }).pipe(
    mapParseError({
      code: 'command-continuation-payload-invalid',
      prefix: 'Invalid encoded command settlement',
    }),
  );
  if (
    !isEqual(frozen.payload, payload) ||
    !isEqual(frozen.outcome, destinationOutcome)
  ) {
    return yield* makeZerospinError('command-delivery-result-conflict');
  }
  return {
    ...encoded,
    declaration: binding.declaration,
    sourceIndex: delivery.sourceIndex,
    operationIndex: delivery.operationIndex,
    kind: 'continuation' as const,
    origin: 'command' as const,
  };
});
