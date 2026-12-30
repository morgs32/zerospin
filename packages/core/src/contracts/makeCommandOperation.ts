import { mapParseError, type IZerospinError } from '@zerospin/error';
import { makeShapeCodecs, type IInferPortableRow } from '@zerospin/shapes';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import * as SchemaParser from 'effect/SchemaParser';
import * as SchemaTransformation from 'effect/SchemaTransformation';

import {
  isAggregateDefinition,
  type IAggregateDefinition,
} from '../aggregate/defineAggregate.ts';
import { VersionSchema } from '../declaration/VersionSchema.ts';
import { isServiceDefinition } from '../service/defineService.ts';

import {
  continuationRef,
  type ICommandDestination,
  type ICommandOperation,
  type ICommandOperationProps,
} from './commandOperation.ts';
import type { IContinuationRelease } from './continuation.ts';
import type { IContinuationReference } from './ContractOperationsSchema.ts';
import {
  isAggregateContract,
  isContract,
  isOrdinaryContract,
  isServiceContract,
} from './make/constructContractRelease.ts';
import {
  makeOperationDefinition,
  type ICommandOperationBinding,
  type IOperationDefinition,
} from './operationDefinition.ts';
import type {
  IAggregateContractRelease,
  IServiceContractRelease,
} from './types.ts';

type ICommandOperationEncoded<
  DESTINATION extends ICommandDestination,
  CONTRACT extends IAggregateContractRelease | IServiceContractRelease,
> = Readonly<{
  operationName: 'command';
  family: DESTINATION extends { readonly aggregate: IAggregateDefinition }
    ? 'aggregate'
    : 'service';
  destinationName: DESTINATION extends {
    readonly aggregate: IAggregateDefinition;
  }
    ? DESTINATION['aggregate']['name']
    : DESTINATION extends { readonly service: { readonly name: string } }
      ? DESTINATION['service']['name']
      : never;
  destinationVersion: DESTINATION['version'];
  contractName: CONTRACT['commandName'];
  contractVersion: CONTRACT['version'];
  aggregateId: string | null;
  payload: IInferPortableRow<CONTRACT['payload']>;
  continuation?: IContinuationReference;
}>;

/** Bind a destination command and an optional continuation in the sending release. */
export function makeCommandOperation<
  const DESTINATION extends ICommandDestination,
  const CONTRACT extends DESTINATION extends {
    readonly aggregate: IAggregateDefinition;
  }
    ? IAggregateContractRelease
    : IServiceContractRelease,
  const CONTINUATION extends
    | (IContinuationRelease & { readonly continues: NoInfer<CONTRACT> })
    | undefined = undefined,
>(props: {
  destination: DESTINATION;
  contract: CONTRACT & {
    readonly external?: never;
    readonly agentResource?: never;
    readonly continues?: never;
  };
  continuation?: CONTINUATION;
}): IOperationDefinition<
  ICommandOperationProps<DESTINATION, CONTRACT>,
  ICommandOperation<DESTINATION, CONTRACT, CONTINUATION>,
  ICommandOperationEncoded<DESTINATION, CONTRACT>,
  IZerospinError<'contract-program-operation-invalid'>
> &
  ICommandOperationBinding<DESTINATION, CONTRACT, NonNullable<CONTINUATION>>;
export function makeCommandOperation(props: {
  destination: ICommandDestination;
  contract: IAggregateContractRelease | IServiceContractRelease;
  continuation?: IContinuationRelease;
}): unknown {
  const { destination, contract, continuation } = props;
  if (Object.hasOwn(props, 'continuation') && continuation === undefined) {
    throw new Error(
      'A continuation must continue the exact destination command',
    );
  }
  Schema.decodeUnknownSync(
    Schema.Struct({
      destination: Schema.Unknown,
      contract: Schema.Unknown,
      continuation: Schema.optionalKey(Schema.Unknown),
    }),
    { onExcessProperty: 'error' },
  )(props);
  const aggregate =
    'aggregate' in destination && isAggregateDefinition(destination.aggregate);
  const service =
    'service' in destination && isServiceDefinition(destination.service);
  if (aggregate === service || !Schema.is(VersionSchema)(destination.version)) {
    throw new Error(
      'Command operations require a canonical owner definition and release version',
    );
  }
  if (
    !(aggregate
      ? isAggregateContract(contract)
      : isServiceContract(contract)) ||
    !isOrdinaryContract(contract)
  ) {
    throw new Error(
      'Command operations require an ordinary contract of the destination family',
    );
  }
  Schema.decodeUnknownSync(
    aggregate
      ? Schema.Struct({ aggregate: Schema.Unknown, version: VersionSchema })
      : Schema.Struct({ service: Schema.Unknown, version: VersionSchema }),
    { onExcessProperty: 'error' },
  )(destination);
  const owner = aggregate ? destination.aggregate : destination.service;
  if (owner === undefined) {
    throw new Error('Command operation owner is missing');
  }
  const family = aggregate ? 'aggregate' : 'service';
  const payload = makeShapeCodecs(contract.payload).portableCompleteCodec;
  if (
    continuation !== undefined &&
    (!isContract(continuation) || continuation.continues !== contract)
  ) {
    throw new Error(
      'A continuation must continue the exact destination command',
    );
  }
  const binding = continuation === undefined ? {} : { continuation };
  const reference = continuationRef(continuation);
  const DomainContinuation = Schema.declare(
    (value): value is IContinuationRelease =>
      continuation !== undefined && value === continuation,
  );
  const WireContinuation =
    continuation === undefined
      ? Schema.Never
      : Schema.Struct({
          commandName: Schema.Literal(continuation.commandName),
          version: Schema.Literal(continuation.version),
        });
  const Domain = Schema.Struct({
    operationName: Schema.Literal('command'),
    destination: Schema.declare(
      (value): value is typeof destination => value === destination,
    ),
    contract: Schema.declare(
      (value): value is typeof contract => value === contract,
    ),
    aggregateId: aggregate ? Schema.NonEmptyString : Schema.Null,
    payload: Schema.toType(payload),
    continuation: Schema.optionalKey(DomainContinuation),
  }).check(
    Schema.makeFilter(
      operation =>
        operation.continuation === continuation ||
        'Missing required continuation',
    ),
  );
  const ownedDomain = Schema.declareConstructor<typeof Domain.Type>()(
    [Domain],
    ([codec]) =>
      (value, _ast, options) =>
        SchemaParser.decodeUnknownEffect(codec)(value, options).pipe(
          Effect.map(operation =>
            Object.freeze({
              ...operation,
              payload: structuredClone(operation.payload),
            }),
          ),
        ),
  );
  const Portable = Schema.Struct({
    operationName: Schema.Literal('command'),
    family: Schema.Literal(family),
    destinationName: Schema.Literal(owner.name),
    destinationVersion: Schema.Literal(destination.version),
    contractName: Schema.Literal(contract.commandName),
    contractVersion: Schema.Literal(contract.version),
    aggregateId: aggregate ? Schema.NonEmptyString : Schema.Null,
    payload,
    continuation: Schema.optionalKey(WireContinuation),
  }).check(
    Schema.makeFilter(
      operation =>
        (operation.continuation === undefined) ===
          (continuation === undefined) || 'Missing or unexpected continuation',
    ),
  );
  const schema = Portable.pipe(
    Schema.decodeTo(
      ownedDomain,
      SchemaTransformation.transform({
        decode: (operation): typeof Domain.Type => ({
          operationName: operation.operationName,
          destination,
          contract,
          aggregateId: operation.aggregateId,
          payload: operation.payload,
          ...binding,
        }),
        encode: (operation): typeof Portable.Type => ({
          operationName: operation.operationName,
          family,
          destinationName: owner.name,
          destinationVersion: destination.version,
          contractName: contract.commandName,
          contractVersion: contract.version,
          aggregateId: operation.aggregateId,
          payload: operation.payload,
          ...reference,
        }),
      }),
    ),
  );

  const input = aggregate
    ? Schema.Struct({
        payload: Schema.toType(payload),
        aggregateId: Schema.NonEmptyString,
      })
    : Schema.Struct({
        payload: Schema.toType(payload),
      });
  return makeOperationDefinition(
    schema,
    (value: unknown) =>
      Effect.suspend(() =>
        Schema.decodeUnknownEffect(input)(value, {
          onExcessProperty: 'error',
        }).pipe(
          Effect.flatMap(decoded =>
            Schema.decodeUnknownEffect(Schema.toType(schema))(
              {
                operationName: 'command',
                destination,
                contract,
                aggregateId:
                  'aggregateId' in decoded ? decoded.aggregateId : null,
                payload: decoded.payload,
                ...binding,
              },
              { onExcessProperty: 'error' },
            ),
          ),
          Effect.updateContext<never, never>(() => Context.empty()),
          mapParseError({
            code: 'contract-program-operation-invalid',
            prefix: 'Invalid destination command operation',
          }),
        ),
      ),
    {
      operationName: 'command',
      destination,
      contract,
      ...binding,
    },
  );
}
