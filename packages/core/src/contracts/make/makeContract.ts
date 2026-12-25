import type { IFrameworkError } from '@zerospin/error';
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
import type { IFailures, IFailureType } from '../failures.ts';
import type {
  IAggregateOperationDefinitions,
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
  type IResultSchemaType,
  type IValidProgramOutput,
} from './constructContractRelease.ts';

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

export function makeContract<
  const DEFINITION extends IContractDefinition,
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
  const OPERATIONS extends IOperations<DEFINITION> = Record<never, never>,
  PROGRAM extends Effect.Effect<
    unknown,
    | IFrameworkError
    | NoInfer<Extract<IFailureType<FAILURE>, { readonly scope: 'contract' }>>,
    unknown
  > = Effect.Effect<void>,
>(props: {
  definition: DEFINITION;
  resource?: never;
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
      IScope<DEFINITION>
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
        IScope<DEFINITION>
      >,
      NoInfer<OPERATIONS>,
      PAYLOAD
    >,
  ) => PROGRAM & NoInfer<IValidProgramOutput<PROGRAM, NoInfer<RESULT_SCHEMA>>>;
}): IRelease<
  DEFINITION,
  IContractRelease<
    DEFINITION['name'],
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
    IScope<DEFINITION>,
    OPERATIONS,
    undefined
  > & { readonly external?: never }
> &
  ([CLAIMS] extends [never]
    ? { readonly claims?: never }
    : { readonly claims: CLAIMS });
export function makeContract<
  const DEFINITION extends IContractDefinition,
  const RESOURCE extends IAgentResource,
  const VERSION extends number,
  const MODELS extends IReadProjections = Record<never, never>,
  const FAILURE extends IFailures = Record<never, never>,
  RESULT_SCHEMA extends Schema.Codec<unknown, unknown> | undefined = undefined,
  GUARD_REQUIREMENTS = never,
  const OPERATIONS extends IOperations<DEFINITION> = Record<never, never>,
  PROGRAM extends Effect.Effect<unknown, IContractFailure, unknown> =
    Effect.Effect<void>,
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
    GUARD_REQUIREMENTS,
    OPERATIONS,
    PROGRAM,
    IScope<DEFINITION>
  >,
): IRelease<
  DEFINITION,
  IAgentContractRelease<
    DEFINITION['name'],
    RESOURCE,
    VERSION,
    MODELS,
    FAILURE,
    RESULT_SCHEMA,
    GUARD_REQUIREMENTS,
    OPERATIONS,
    PROGRAM,
    IScope<DEFINITION>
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
