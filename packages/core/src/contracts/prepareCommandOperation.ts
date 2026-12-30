import { makeZerospinError, mapParseError } from '@zerospin/error';
import '@zerospin/server-only';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IAnyAggregateRelease } from '../aggregate/types.ts';
import { executionContracts } from '../declaration/assembleOwnerContracts.ts';
import type { IAnyServiceRelease } from '../service/types.ts';

import type { ICommandOperation } from './commandOperation.ts';
import { encodePayload } from './encodePayload.ts';
import { isOrdinaryContract } from './make/constructContractRelease.ts';
import { getCommandOperationDeclarations } from './operationSchema.ts';
import {
  RecordedCommandSchema,
  type CommandOperationDeclarationSchema,
} from './RecordedCommandSchema.ts';

/** Encode the destination input once, inside the original source execution transaction. Replay never calls this. */
export const prepareCommandOperation = Effect.fn('prepareCommandOperation')(
  function* (props: {
    operation: ICommandOperation;
    sourceRelease: IAnyAggregateRelease | IAnyServiceRelease;
    declaration: typeof CommandOperationDeclarationSchema.Type;
  }) {
    const { operation, sourceRelease, declaration } = props;
    const { destination, contract, aggregateId } = operation;
    const aggregate =
      'aggregate' in destination && destination.aggregate !== undefined;
    const owner = aggregate ? destination.aggregate : destination.service;
    if (owner === undefined) {
      return yield* makeZerospinError(
        'command-operation-destination-unregistered',
      );
    }
    const operations = getCommandOperationDeclarations(
      sourceRelease,
      declaration,
    );
    const matchingKeys = Object.keys(operations ?? {}).filter(key => {
      const leaf = operations?.[key];
      return (
        leaf?.operationName === 'command' &&
        leaf.contract === contract &&
        leaf.destination === destination &&
        leaf.continuation === operation.continuation
      );
    });
    const [operationKey] = matchingKeys;
    if (
      operationKey === undefined ||
      (operation.continuation !== undefined && matchingKeys.length !== 1) ||
      !isOrdinaryContract(contract)
    ) {
      return yield* makeZerospinError(
        'command-operation-destination-unregistered',
      );
    }
    const leaf = operations?.[operationKey];
    if (leaf?.operationName !== 'command') {
      return yield* makeZerospinError(
        'command-operation-destination-unregistered',
      );
    }
    yield* Schema.decodeUnknownEffect(Schema.toType(leaf.schema))(operation, {
      onExcessProperty: 'error',
    }).pipe(
      mapParseError({
        code: 'command-operation-destination-unregistered',
        prefix: 'Invalid operation for the emitting declaration',
      }),
    );
    const payload = yield* encodePayload(contract, {
      version: contract.version,
      payload: operation.payload,
    });
    let continuation;
    if (operation.continuation !== undefined) {
      if (
        executionContracts(sourceRelease)[
          operation.continuation.commandName
        ] !== operation.continuation ||
        operation.continuation.continues !== contract
      ) {
        return yield* makeZerospinError('command-continuation-unregistered');
      }
      continuation = {
        ownerVersion: sourceRelease.version,
        declaration: { ...declaration, operationKey },
      };
    }
    const command = {
      commandName: contract.commandName,
      contractVersion: contract.version,
      payload,
    };
    const recorded = yield* Schema.decodeUnknownEffect(RecordedCommandSchema)(
      aggregate
        ? {
            type: 'aggregate',
            ...(continuation === undefined ? {} : { continuation }),
            command: {
              ...command,
              aggregateName: owner.name,
              aggregateVersion: destination.version,
              aggregateId,
            },
          }
        : {
            type: 'service',
            ...(continuation === undefined ? {} : { continuation }),
            command: {
              ...command,
              serviceName: owner.name,
              serviceVersion: destination.version,
            },
          },
      { onExcessProperty: 'error' },
    ).pipe(
      mapParseError({
        code: 'command-operation-invalid',
        prefix: 'Invalid frozen destination command',
      }),
    );
    Object.freeze(recorded.command);
    return Object.freeze(recorded);
  },
);
