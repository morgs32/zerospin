import { makeZerospinError, mapParseError } from '@zerospin/error';
import '@zerospin/server-only';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IAnyAggregateRelease } from '../aggregate/types.ts';
import { executionContracts } from '../declaration/assembleOwnerContracts.ts';
import type { IAnyServiceRelease } from '../service/types.ts';

import { CommandOutcomeSchema } from './CommandOutcomeSchema.ts';
import { makeContinuationCodec } from './continuation.ts';
import { encodeFrozenInput } from './encodeContinuationPayload.ts';
import {
  isAggregateContract,
  isOrdinaryContract,
  isServiceContract,
} from './make/constructContractRelease.ts';
import { getCommandOperationDeclarations } from './operationSchema.ts';
import { RecordedCommandSchema } from './RecordedCommandSchema.ts';

export const CommandSettlementSchema = Schema.Union([
  CommandOutcomeSchema,
  Schema.Struct({ _tag: Schema.Literal('AdmissionRefused') }),
]);

export type ICommandSettlement = typeof CommandSettlementSchema.Type;

export const CommandContinuationInputSchema = Schema.Struct({
  recorded: RecordedCommandSchema,
  outcome: Schema.toType(CommandSettlementSchema),
});
export type ICommandContinuationInput =
  typeof CommandContinuationInputSchema.Type;

/** Check the original payload and outcome together, including deliveries without a child. */
const encodeCommandSettlement = Effect.fn('encodeCommandSettlement')(
  function* (props: {
    codec: Schema.Codec<unknown, unknown>;
    input: ICommandContinuationInput;
  }) {
    const { codec, input } = props;
    const payload = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Schema.JsonObject),
    )(input.recorded.command.payload, { onExcessProperty: 'error' }).pipe(
      mapParseError({
        code: 'command-continuation-payload-invalid',
        prefix: 'Invalid frozen command operation payload',
      }),
    );
    const outcome = yield* Schema.encodeUnknownEffect(CommandSettlementSchema)(
      input.outcome,
      { onExcessProperty: 'error' },
    ).pipe(
      mapParseError({
        code: 'command-continuation-result-invalid',
        prefix: 'Invalid destination command outcome',
      }),
    );
    return yield* encodeFrozenInput({ codec, payload, outcome });
  },
);

/** A continuation uses its emitting operation. Otherwise validate on the addressed destination. */
export const prepareCommandSettlement = Effect.fn('prepareCommandSettlement')(
  function* (
    release: IAnyAggregateRelease | IAnyServiceRelease,
    request: unknown,
  ) {
    const input = yield* Schema.decodeUnknownEffect(
      CommandContinuationInputSchema,
    )(request, { onExcessProperty: 'error' }).pipe(
      mapParseError({
        code: 'command-delivery-outcome-invalid',
        prefix: 'Invalid recorded settlement',
      }),
    );
    const { recorded } = input;
    if (recorded.continuation !== undefined) {
      return yield* buildCommandContinuation(release, input);
    }
    const { command } = recorded;
    const contract = release.contracts[command.commandName];
    const matches =
      recorded.type === 'aggregate'
        ? isAggregateContract(contract) &&
          release.name === recorded.command.aggregateName &&
          release.version === recorded.command.aggregateVersion
        : isServiceContract(contract) &&
          release.name === recorded.command.serviceName &&
          release.version === recorded.command.serviceVersion;
    if (
      !matches ||
      contract === undefined ||
      !isOrdinaryContract(contract) ||
      contract.commandName !== command.commandName ||
      contract.version !== command.contractVersion
    ) {
      return yield* makeZerospinError('command-delivery-result-conflict');
    }
    yield* encodeCommandSettlement({
      codec: makeContinuationCodec(contract),
      input,
    });
    return null;
  },
);

/** Resolve the exact emitting operation and freeze the destination settlement. */
export const buildCommandContinuation = Effect.fn('buildCommandContinuation')(
  function* (
    release: IAnyAggregateRelease | IAnyServiceRelease,
    input: ICommandContinuationInput,
  ) {
    const { recorded } = input;
    const { continuation, command, type } = recorded;
    if (continuation === undefined) return null;
    if (release.version !== continuation.ownerVersion) {
      return yield* makeZerospinError('command-continuation-owner-mismatch');
    }
    const operations = getCommandOperationDeclarations(
      release,
      continuation.declaration,
    );
    const operation = Object.hasOwn(
      operations ?? {},
      continuation.declaration.operationKey,
    )
      ? operations?.[continuation.declaration.operationKey]
      : undefined;
    if (
      operation?.operationName !== 'command' ||
      operation.contract.commandName !== command.commandName ||
      operation.contract.version !== command.contractVersion ||
      (type === 'aggregate'
        ? operation.destination.aggregate?.name !==
            recorded.command.aggregateName ||
          operation.destination.version !== recorded.command.aggregateVersion
        : operation.destination.service?.name !==
            recorded.command.serviceName ||
          operation.destination.version !== recorded.command.serviceVersion)
    ) {
      return yield* makeZerospinError('command-continuation-unregistered');
    }
    const contract = operation.continuation;
    if (
      contract === undefined ||
      !isOrdinaryContract(operation.contract) ||
      contract.continues !== operation.contract ||
      executionContracts(release)[contract.commandName] !== contract
    ) {
      return yield* makeZerospinError('command-continuation-unregistered');
    }
    const payload = yield* encodeCommandSettlement({
      codec: contract.continuationCodec,
      input,
    });
    return {
      commandName: contract.commandName,
      contractVersion: contract.version,
      payload,
    };
  },
);
