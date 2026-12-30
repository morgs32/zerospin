import type { ITypeError } from '@zerospin/shapes';
import type * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IModel } from '../models/types.ts';

import type { IAggregateExternalOperation } from './aggregateExternalOperation.ts';
import type {
  ICommandDestination,
  ICommandOperation,
} from './commandOperation.ts';
import type { IContinuationRelease } from './continuation.ts';
import type { IPayloadFieldDescriptor } from './make/constructContractRelease.ts';
import type { IServiceExternalOperation } from './serviceExternalOperation.ts';
import type {
  IAggregateContractRelease,
  IAnyOperation,
  IContractOutput,
  IOperationName,
  IServiceContractRelease,
} from './types.ts';

export type IModelOperationBinding<
  MODEL extends IModel = IModel,
  NAME extends IOperationName = IOperationName,
> = Readonly<{ model: MODEL; operationName: NAME }>;
export type ICommandOperationBinding<
  DESTINATION extends ICommandDestination = ICommandDestination,
  CONTRACT extends IAggregateContractRelease | IServiceContractRelease =
    | IAggregateContractRelease
    | IServiceContractRelease,
  CONTINUATION extends IContinuationRelease = IContinuationRelease,
> = Readonly<{
  operationName: 'command';
  destination: DESTINATION;
  contract: CONTRACT;
  continuation?: CONTINUATION;
}>;
export type IExternalOperationBinding<
  FAMILY extends 'aggregate' | 'service' = 'aggregate' | 'service',
> = Readonly<{
  operationName: 'external';
  family: FAMILY;
  contractName: string;
  contractVersion: number;
  payload: Record<string, IPayloadFieldDescriptor>;
}>;
type IOperationBinding =
  | IModelOperationBinding
  | ICommandOperationBinding
  | IExternalOperationBinding;

/** An operation's domain declaration, portable schema, and lazy constructor. */
export type IOperationDefinition<
  PROPS,
  OPERATION extends IContractOutput,
  ENCODED,
  ERROR,
  SERVICES = never,
> = Readonly<{
  schema: Schema.Codec<OPERATION, ENCODED>;
  make: {
    bivarianceHack(props: PROPS): Effect.Effect<OPERATION, ERROR, SERVICES>;
  }['bivarianceHack'];
}>;

/** Erased definition witness; callers retain concrete maker arguments through the map. */
export type IAnyOperationDefinition<
  OPERATION extends IContractOutput = IContractOutput,
> = IOperationBinding &
  Readonly<{
    schema: Schema.Codec<OPERATION, unknown>;
    make: (props: never) => Effect.Effect<OPERATION, unknown, unknown>;
  }>;
export interface IOperationDefinitions {
  readonly [name: string]: IAnyOperationDefinition;
}
export type ILocalOperations = Readonly<
  Record<
    string,
    IAnyOperationDefinition<IAnyOperation> & IModelOperationBinding
  >
>;
export type IAggregateOperationDefinitions = Readonly<
  Record<
    string,
    IAnyOperationDefinition<
      IAnyOperation | IAggregateExternalOperation | ICommandOperation
    > &
      (
        | IModelOperationBinding
        | ICommandOperationBinding
        | IExternalOperationBinding<'aggregate'>
      )
  >
>;
export type IServiceOperationDefinitions = Readonly<
  Record<
    string,
    IAnyOperationDefinition<
      IAnyOperation | IServiceExternalOperation | ICommandOperation
    > &
      (
        | IModelOperationBinding
        | ICommandOperationBinding
        | IExternalOperationBinding<'service'>
      )
  >
>;
export type IInferOperation<DEFINITION extends IAnyOperationDefinition> =
  DEFINITION['schema']['Type'];
export type IInferOperationEncoded<DEFINITION extends IAnyOperationDefinition> =
  DEFINITION['schema']['Encoded'];
declare const recordsOperation: unique symbol;
export interface IRecordsOperation {
  readonly [recordsOperation]: true;
}

// This requirement marks Effects produced by the injected recorders. The
// evaluator supplies those recorders directly, so no owner Layer provides it.
export type IProgramServices<PROGRAM> = Exclude<
  Effect.Services<PROGRAM>,
  IRecordsOperation
>;
export type IRecordsOperations<PROGRAM> = [
  Extract<Effect.Services<PROGRAM>, IRecordsOperation>,
] extends [never]
  ? false
  : true;
export type IRequiresRecordingProgram<PROGRAM> =
  IRecordsOperations<PROGRAM> extends true
    ? unknown
    : ITypeError<'Contract program must record an operation'>;

export type IRecordingOperations<DEFINITIONS extends IOperationDefinitions> = {
  readonly [KEY in keyof DEFINITIONS]: (
    props: Parameters<DEFINITIONS[KEY]['make']>[0],
  ) => Effect.Effect<
    void,
    Effect.Error<ReturnType<DEFINITIONS[KEY]['make']>>,
    Effect.Services<ReturnType<DEFINITIONS[KEY]['make']>> | IRecordsOperation
  >;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// A copied binding could attach a different continuation to a maker that still
// records the original operation. Only the factory can bind these together.
const outgoingOperations = new WeakSet<object>();

function isOperationModel(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.modelName === 'string' &&
    typeof value.version === 'number'
  );
}

export function isOperationDefinition(
  value: unknown,
): value is IAnyOperationDefinition {
  if (typeof value !== 'object' || value === null) return false;
  if (
    !('schema' in value) ||
    !Schema.isSchema(value.schema) ||
    !('make' in value) ||
    typeof value.make !== 'function'
  ) {
    return false;
  }
  if (!('operationName' in value)) return false;
  if (value.operationName === 'command' || value.operationName === 'external') {
    return outgoingOperations.has(value);
  }
  return (
    (value.operationName === 'create' ||
      value.operationName === 'update' ||
      value.operationName === 'delete' ||
      value.operationName === 'move') &&
    'model' in value &&
    isOperationModel(value.model)
  );
}

export function makeOperationDefinition<
  PROPS,
  OPERATION extends IContractOutput,
  ENCODED,
  ERROR,
  SERVICES,
  BINDING extends IOperationBinding,
>(
  schema: Schema.Codec<OPERATION, ENCODED>,
  make: (props: PROPS) => Effect.Effect<OPERATION, ERROR, SERVICES>,
  binding: BINDING,
): BINDING &
  Readonly<{
    schema: Schema.Codec<OPERATION, ENCODED>;
    make: (props: PROPS) => Effect.Effect<OPERATION, ERROR, SERVICES>;
  }> {
  const definition = { ...binding, schema, make };
  Object.freeze(definition);
  outgoingOperations.add(definition);
  return definition;
}
