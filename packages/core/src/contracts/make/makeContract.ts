import type { Effect, Schema } from 'effect';

import type {
  IAgentContractBehavior,
  IAgentContractRelease,
  IAgentResource,
} from '../agentContract.ts';
import {
  isAggregateContractDefinition,
  isServiceContractDefinition,
  type IAggregateContractDefinition,
  type IContractDefinition,
} from '../definition.ts';
import type { IFailures } from '../failures.ts';
import type {
  IAggregateOperationDefinitions,
  IProgramServices,
  IRequiresRecordingProgram,
  IServiceOperationDefinitions,
} from '../operationDefinition.ts';
import type {
  IAssertReadProjections,
  IProjectedReadModels,
  IReadProjections,
} from '../readProjection.ts';
import type {
  IAggregateContractRelease,
  IContractFailure,
  IContractInput,
  IContractProgramInput,
  IContractRelease,
  IServiceContractRelease,
} from '../types.ts';

import {
  constructAgentContractRelease,
  constructContractRelease,
  type IPayloadFieldDescriptor,
} from './constructContractRelease.ts';
import type {
  ICallbackInput,
  IContractCallbacks,
  IDeclaredContractFailure,
  IEffectiveCallback,
  IEffectiveResult,
  IHasSharedProgram,
  IOnlyContractFields,
  IRequireProgram,
  IResultSchemaType,
  IValidProgramOutput,
} from './contractBehavior.ts';

type IScope<OWNER> = OWNER extends IAggregateContractDefinition
  ? { aggregateId: string }
  : { aggregateId?: never };
type IOperations<OWNER> = OWNER extends IAggregateContractDefinition
  ? IAggregateOperationDefinitions
  : IServiceOperationDefinitions;
type IRelease<
  OWNER,
  CONTRACT extends IContractRelease,
> = OWNER extends IAggregateContractDefinition
  ? IAggregateContractRelease<CONTRACT>
  : IServiceContractRelease<CONTRACT>;

type ISharedInput<
  PAYLOAD extends Record<string, IPayloadFieldDescriptor>,
  MODELS extends IReadProjections,
  FAILURE extends IFailures,
  SCOPE,
> = IContractInput<
  PAYLOAD,
  IProjectedReadModels<MODELS>,
  [FAILURE] extends [never] ? Record<never, never> : FAILURE,
  SCOPE
>;

export function makeContract<
  const DEFINITION extends IContractDefinition,
  PAYLOAD extends Record<string, IPayloadFieldDescriptor>,
  const VERSION extends number,
  RESULT_SCHEMA extends Schema.Codec<unknown, unknown> | undefined = undefined,
  const MODELS extends IReadProjections = Record<never, never>,
  const FAILURE extends IFailures = Record<never, never>,
  GUARD extends Effect.Effect<void, IContractFailure, unknown> = never,
  const OPERATIONS extends IOperations<DEFINITION> = Record<never, never>,
  PROGRAM extends Effect.Effect<
    unknown,
    NoInfer<IDeclaredContractFailure<FAILURE>>,
    unknown
  > = never,
  CALLBACKS extends IContractCallbacks = {},
>(
  props: {
    definition: DEFINITION;
    resource?: never;
    guard?: (
      input: ISharedInput<PAYLOAD, MODELS, FAILURE, IScope<DEFINITION>>,
    ) => GUARD &
      NoInfer<Effect.Effect<void, IDeclaredContractFailure<FAILURE>, unknown>>;
    failures?: FAILURE;
    models?: MODELS & IAssertReadProjections<NoInfer<MODELS>>;
    operations?: OPERATIONS;
    payload: PAYLOAD;
    version: VERSION;
    result?: RESULT_SCHEMA;
    program?: (
      input: IContractProgramInput<
        ISharedInput<PAYLOAD, MODELS, FAILURE, IScope<DEFINITION>>,
        NoInfer<OPERATIONS>
      >,
    ) => PROGRAM &
      NoInfer<
        IValidProgramOutput<
          PROGRAM,
          IEffectiveResult<CALLBACKS, RESULT_SCHEMA>
        > &
          IRequiresRecordingProgram<PROGRAM>
      >;
  } & CALLBACKS &
    NoInfer<
      IOnlyContractFields<CALLBACKS, 'definition' | 'resource' | 'payload'> &
        IRequireProgram<IEffectiveResult<CALLBACKS, RESULT_SCHEMA>, void>
    >,
): IRelease<
  DEFINITION,
  IContractRelease<
    DEFINITION['name'],
    Readonly<PAYLOAD>,
    VERSION,
    IResultSchemaType<IEffectiveResult<CALLBACKS, RESULT_SCHEMA>>,
    Record<VERSION, Readonly<PAYLOAD>>,
    MODELS,
    IEffectiveCallback<CALLBACKS, 'program', PROGRAM, Effect.Effect<void>>,
    IProgramServices<PROGRAM> | Effect.Services<GUARD>,
    FAILURE,
    Record<VERSION, FAILURE>,
    Effect.Services<GUARD>,
    IScope<DEFINITION>,
    OPERATIONS,
    undefined,
    {
      readonly guard: GUARD;
      readonly guardInput: ICallbackInput<CALLBACKS, 'guard'>;
      readonly programInput: ICallbackInput<CALLBACKS, 'program'>;
      readonly hasSharedProgram: IHasSharedProgram<CALLBACKS>;
    }
  > & {
    readonly external?: never;
    readonly continues?: never;
  }
>;
export function makeContract<
  const DEFINITION extends IContractDefinition,
  const RESOURCE extends IAgentResource,
  const VERSION extends number,
  const MODELS extends IReadProjections = Record<never, never>,
  const FAILURE extends IFailures = Record<never, never>,
  RESULT_SCHEMA extends Schema.Codec<unknown, unknown> | undefined = undefined,
  GUARD extends Effect.Effect<void, IContractFailure, unknown> = never,
  const OPERATIONS extends IOperations<DEFINITION> = Record<never, never>,
  PROGRAM extends Effect.Effect<unknown, IContractFailure, unknown> = never,
  CALLBACKS extends IContractCallbacks = {},
>(
  props: {
    definition: DEFINITION;
    resource: RESOURCE;
    version: VERSION;
    models?: MODELS & IAssertReadProjections<NoInfer<MODELS>>;
    operations?: OPERATIONS;
  } & IAgentContractBehavior<
    RESOURCE,
    MODELS,
    FAILURE,
    RESULT_SCHEMA,
    GUARD,
    OPERATIONS,
    PROGRAM,
    IScope<DEFINITION>,
    IEffectiveResult<CALLBACKS, RESULT_SCHEMA>
  > &
    CALLBACKS &
    NoInfer<
      IOnlyContractFields<
        CALLBACKS,
        'definition' | 'resource' | 'payload' | 'up' | 'down'
      >
    >,
): IRelease<
  DEFINITION,
  IAgentContractRelease<
    DEFINITION['name'],
    RESOURCE,
    VERSION,
    MODELS,
    FAILURE,
    IEffectiveResult<CALLBACKS, RESULT_SCHEMA>,
    Effect.Services<GUARD>,
    OPERATIONS,
    IEffectiveCallback<CALLBACKS, 'program', PROGRAM, Effect.Effect<void>>,
    IScope<DEFINITION>,
    undefined,
    {
      readonly guard: GUARD;
      readonly guardInput: ICallbackInput<CALLBACKS, 'guard'>;
      readonly programInput: ICallbackInput<CALLBACKS, 'program'>;
      readonly hasSharedProgram: false;
    }
  >
>;
export function makeContract({
  definition,
  ...props
}: {
  definition: IContractDefinition;
}): unknown {
  if (
    !isAggregateContractDefinition(definition) &&
    !isServiceContractDefinition(definition)
  ) {
    throw new Error('A canonical contract definition is required');
  }
  return 'resource' in props
    ? constructAgentContractRelease(definition, props)
    : constructContractRelease(definition, props);
}
