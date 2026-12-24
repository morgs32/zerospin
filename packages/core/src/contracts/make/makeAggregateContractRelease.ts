import type { IFrameworkError } from '@zerospin/error';
import type { Effect, Schema } from 'effect';

import {
  isAggregateContractDefinition,
  type IAggregateContractDefinition,
} from '../definition.ts';
import type { IFailures, IFailureType } from '../failures.ts';
import type { IAggregateOperationDefinitions } from '../operationDefinition.ts';
import type {
  IAssertReadProjections,
  IProjectedReadModels,
  IReadProjections,
} from '../readProjection.ts';
import type {
  IAggregateContractRelease,
  IContractInput,
  IContractProgramInput,
  IContractRelease,
} from '../types.ts';

import {
  constructContractRelease,
  readConstructedContract,
  type IPayloadFieldDescriptor,
  type IResultSchemaType,
  type IValidProgramOutput,
} from './constructContractRelease.ts';

export function makeAggregateContractRelease<
  COMMAND_NAME extends string,
  PAYLOAD extends Record<string, IPayloadFieldDescriptor>,
  const VERSION extends number,
  RESULT_SCHEMA extends Schema.Codec<unknown, unknown> | undefined = undefined,
  const MODELS extends IReadProjections = Record<never, never>,
  const FAILURE extends IFailures = Record<never, never>,
  CLAIMS extends Schema.Codec<
    Readonly<Record<string, unknown>> | null,
    unknown
  > = never,
  GUARD_REQUIREMENTS = never,
  const OPERATIONS extends IAggregateOperationDefinitions = Record<
    never,
    never
  >,
  PROGRAM extends Effect.Effect<
    unknown,
    | IFrameworkError
    | NoInfer<Extract<IFailureType<FAILURE>, { readonly scope: 'contract' }>>,
    unknown
  > = Effect.Effect<void>,
>(
  definition: IAggregateContractDefinition<COMMAND_NAME>,
  props: {
    claims?: CLAIMS;
    guard?: (
      input: IContractInput<
        PAYLOAD,
        IProjectedReadModels<MODELS>,
        [FAILURE] extends [never] ? Record<never, never> : NoInfer<FAILURE>,
        NoInfer<
          [CLAIMS] extends [never]
            ? Readonly<Record<string, unknown>> | null
            : CLAIMS['Type']
        >,
        { aggregateId: string }
      >,
    ) => Effect.Effect<
      void,
      | IFrameworkError
      | NoInfer<Extract<IFailureType<FAILURE>, { readonly scope: 'contract' }>>,
      GUARD_REQUIREMENTS
    >;
    failures?: FAILURE;
    models?: MODELS & IAssertReadProjections<NoInfer<MODELS>>;
    operations?: OPERATIONS;
    payload: PAYLOAD;
    version: VERSION;
    result?: RESULT_SCHEMA;
    program?: (
      input: IContractProgramInput<
        IContractInput<
          PAYLOAD,
          IProjectedReadModels<MODELS>,
          [FAILURE] extends [never] ? Record<never, never> : NoInfer<FAILURE>,
          [CLAIMS] extends [never]
            ? Readonly<Record<string, unknown>> | null
            : CLAIMS['Type'],
          { aggregateId: string }
        >,
        NoInfer<OPERATIONS>,
        PAYLOAD
      >,
    ) => PROGRAM &
      NoInfer<IValidProgramOutput<PROGRAM, NoInfer<RESULT_SCHEMA>>>;
  },
) {
  if (!isAggregateContractDefinition(definition)) {
    throw new Error('A canonical aggregate contract definition is required');
  }
  return readConstructedContract<
    IAggregateContractRelease<
      IContractRelease<
        COMMAND_NAME,
        Readonly<PAYLOAD>,
        VERSION,
        IResultSchemaType<RESULT_SCHEMA>,
        Record<VERSION, Readonly<PAYLOAD>>,
        MODELS,
        PROGRAM,
        Effect.Services<PROGRAM> | GUARD_REQUIREMENTS,
        FAILURE,
        Record<VERSION, FAILURE>,
        CLAIMS,
        GUARD_REQUIREMENTS,
        { aggregateId: string },
        OPERATIONS,
        undefined
      > & { readonly external?: never }
    > &
      ([CLAIMS] extends [never]
        ? { readonly claims?: never }
        : { readonly claims: CLAIMS })
  >(constructContractRelease(definition, props));
}
