import type { IAnyError, IFrameworkError } from '@zerospin/error';
import type { Effect, Schema } from 'effect';

import { assertSameCoreInstance } from '../../assertSameCoreInstance.ts';
import type {
  IExistingRemovals,
  IPatch,
  IPatched,
} from '../../declaration/patchRecord.ts';
import type { IInferCommandPayload } from '../../models/types.ts';
import type {
  IAgentContractBehavior,
  IAgentContractRelease,
  IAgentResource,
} from '../agentContract.ts';
import { AggregateContractRelease } from '../AggregateContractRelease.ts';
import type { DownAdapterRefused } from '../DownAdapterRefused.ts';
import type { IFailures, IFailureType } from '../failures.ts';
import type {
  IAggregateOperationDefinitions,
  IServiceOperationDefinitions,
} from '../operationDefinition.ts';
import type {
  IAssertReadProjectionPatch,
  IProjectedReadModels,
  IReadProjection,
} from '../readProjection.ts';
import { ServiceContractRelease } from '../ServiceContractRelease.ts';
import type {
  IAggregateContractRelease,
  IContractFailure,
  IContractInput,
  IContractProgramInput,
  IContractRelease,
  IInferContractExecutionRequirements,
  IServiceContractRelease,
} from '../types.ts';

import {
  constructUpgradedAgentContractRelease,
  constructUpgradedContractRelease,
  isContract,
  type IPatchedModels,
  type IPatchedPayload,
  type IPayloadFieldDescriptor,
  type IResultSchemaType,
  type IValidProgramOutput,
} from './constructContractRelease.ts';

type IScope<OWNER> = OWNER extends IAggregateContractRelease
  ? { aggregateId: string }
  : { aggregateId?: never };
type IOperations<OWNER> = OWNER extends IAggregateContractRelease
  ? IAggregateOperationDefinitions
  : IServiceOperationDefinitions;
// A contextually typed program can infer never for an omitted operations map.
type IUpdatedOperations<C extends IContractRelease, PATCH> = [PATCH] extends [
  never,
]
  ? C['operations']
  : IPatched<C['operations'], PATCH>;
type IRelease<
  OWNER,
  CONTRACT extends IContractRelease,
> = OWNER extends IAggregateContractRelease
  ? IAggregateContractRelease<CONTRACT>
  : IServiceContractRelease<CONTRACT>;

export function upgradeContract<
  C extends (IAggregateContractRelease | IServiceContractRelease) & {
    readonly external?: never;
    readonly agentResource?: never;
  },
  const NEXT_VERSION extends number,
  PATCH extends Record<string, IPayloadFieldDescriptor | null> = Record<
    never,
    never
  >,
  const MODEL_PATCH extends Readonly<Record<string, IReadProjection | null>> =
    Record<never, never>,
  const FAILURE_PATCH extends IPatch<IFailures> = {},
  FAILURE extends IFailures = IPatched<C['failures'], FAILURE_PATCH>,
  CLAIMS extends Schema.Codec<
    Readonly<Record<string, unknown>> | null,
    unknown
  > = NonNullable<C['claims']>,
  GUARD_REQUIREMENTS = NonNullable<C['__guardRequirements']>,
  RESULT_SCHEMA extends Schema.Codec<unknown, unknown> | undefined =
    NonNullable<C['result']>,
  const OPERATIONS extends IPatch<IOperations<C>> = {},
  PROGRAM extends Effect.Effect<unknown, IContractFailure, unknown> =
    NonNullable<C['__program']>,
>(props: {
  from: C;
  resource?: never;
  claims?: CLAIMS;
  failures?: FAILURE_PATCH & IExistingRemovals<C['failures'], FAILURE_PATCH>;
  guard?: (
    input: IContractInput<
      IPatchedPayload<C['payload'], PATCH>,
      IProjectedReadModels<IPatchedModels<C['models'], NoInfer<MODEL_PATCH>>>,
      [FAILURE] extends [never] ? C['failures'] : NoInfer<FAILURE>,
      NoInfer<
        [CLAIMS] extends [never]
          ? Readonly<Record<string, unknown>> | null
          : CLAIMS['Type']
      >,
      IScope<C>
    >,
  ) => Effect.Effect<
    void,
    | IFrameworkError
    | NoInfer<Extract<IFailureType<FAILURE>, { scope: 'contract' }>>,
    GUARD_REQUIREMENTS
  >;
  models?: MODEL_PATCH &
    IAssertReadProjectionPatch<C['models'], NoInfer<MODEL_PATCH>>;
  payload?: PATCH & IExistingRemovals<C['payload'], PATCH>;
  version: NEXT_VERSION;
  up?: (props: {
    payload: IContractInput<C['payload']>['payload'];
  }) => Effect.Effect<
    IInferCommandPayload<IPatchedPayload<C['payload'], PATCH>>,
    IAnyError
  >;
  down?: (props: {
    payload: IInferCommandPayload<IPatchedPayload<C['payload'], PATCH>>;
  }) => Effect.Effect<
    IContractInput<C['payload']>['payload'] | typeof DownAdapterRefused,
    IAnyError
  >;
  result?: RESULT_SCHEMA;
  operations?: OPERATIONS & IExistingRemovals<C['operations'], OPERATIONS>;
  program?: (
    input: IContractProgramInput<
      IContractInput<
        IPatchedPayload<C['payload'], PATCH>,
        IProjectedReadModels<IPatchedModels<C['models'], MODEL_PATCH>>,
        [FAILURE] extends [never] ? C['failures'] : NoInfer<FAILURE>,
        [CLAIMS] extends [never]
          ? Readonly<Record<string, unknown>> | null
          : CLAIMS['Type'],
        IScope<C>
      >,
      NoInfer<IUpdatedOperations<C, OPERATIONS>>,
      IPatchedPayload<C['payload'], PATCH>
    >,
  ) => PROGRAM &
    NoInfer<
      IValidProgramOutput<PROGRAM, NoInfer<RESULT_SCHEMA>> &
        Effect.Effect<
          unknown,
          | IFrameworkError
          | Extract<IFailureType<FAILURE>, { scope: 'contract' }>,
          unknown
        >
    >;
}): IRelease<
  C,
  IContractRelease<
    C['commandName'],
    IPatchedPayload<C['payload'], PATCH>,
    NEXT_VERSION,
    IResultSchemaType<RESULT_SCHEMA>,
    NonNullable<C['__payloads']> &
      Record<NEXT_VERSION, IPatchedPayload<C['payload'], PATCH>>,
    IPatchedModels<C['models'], MODEL_PATCH>,
    PROGRAM,
    | IInferContractExecutionRequirements<C>
    | Effect.Services<PROGRAM>
    | GUARD_REQUIREMENTS,
    FAILURE,
    NonNullable<C['__failures']> & Record<NEXT_VERSION, FAILURE>,
    CLAIMS,
    GUARD_REQUIREMENTS,
    IScope<C>,
    IUpdatedOperations<C, OPERATIONS>,
    undefined
  > & { readonly external?: never }
> &
  ([CLAIMS] extends [never]
    ? { readonly claims?: never }
    : { readonly claims: CLAIMS });
export function upgradeContract<
  PREVIOUS extends (IAggregateContractRelease | IServiceContractRelease) & {
    readonly agentResource: IAgentResource;
  },
  const VERSION extends number,
  const MODEL_PATCH extends Readonly<Record<string, IReadProjection | null>> =
    Record<never, never>,
  const FAILURE_PATCH extends IPatch<IFailures> = {},
  FAILURE extends IFailures = IPatched<PREVIOUS['failures'], FAILURE_PATCH>,
  RESULT_SCHEMA extends Schema.Codec<unknown, unknown> | undefined =
    NonNullable<PREVIOUS['result']>,
  GUARD_REQUIREMENTS = NonNullable<PREVIOUS['__guardRequirements']>,
  const OPERATIONS extends IPatch<IOperations<PREVIOUS>> = {},
  PROGRAM extends Effect.Effect<unknown, IContractFailure, unknown> =
    NonNullable<PREVIOUS['__program']>,
>(
  props: {
    from: PREVIOUS;
    version: VERSION;
    resource?: never;
    models?: MODEL_PATCH &
      IAssertReadProjectionPatch<PREVIOUS['models'], NoInfer<MODEL_PATCH>>;
    operations?: OPERATIONS &
      IExistingRemovals<PREVIOUS['operations'], OPERATIONS>;
  } & IAgentContractBehavior<
    PREVIOUS['agentResource'],
    IPatchedModels<PREVIOUS['models'], MODEL_PATCH>,
    FAILURE,
    RESULT_SCHEMA,
    GUARD_REQUIREMENTS,
    IUpdatedOperations<PREVIOUS, OPERATIONS>,
    PROGRAM,
    IScope<PREVIOUS>,
    Effect.Success<NonNullable<PREVIOUS['__program']>>,
    FAILURE_PATCH & IExistingRemovals<PREVIOUS['failures'], FAILURE_PATCH>
  >,
): IRelease<
  PREVIOUS,
  IAgentContractRelease<
    PREVIOUS['commandName'],
    PREVIOUS['agentResource'],
    VERSION,
    IPatchedModels<PREVIOUS['models'], MODEL_PATCH>,
    FAILURE,
    RESULT_SCHEMA,
    GUARD_REQUIREMENTS,
    IUpdatedOperations<PREVIOUS, OPERATIONS>,
    PROGRAM,
    IScope<PREVIOUS>,
    PREVIOUS
  >
>;
export function upgradeContract({
  from,
  ...changes
}: {
  from: IContractRelease;
}): unknown {
  assertSameCoreInstance({
    value: from,
    expected: AggregateContractRelease,
    kind: 'AggregateContractRelease',
  });
  assertSameCoreInstance({
    value: from,
    expected: ServiceContractRelease,
    kind: 'ServiceContractRelease',
  });
  if (!isContract(from)) {
    throw new Error('A canonical contract version is required');
  }
  return from.agentResource === undefined
    ? constructUpgradedContractRelease(from, changes)
    : constructUpgradedAgentContractRelease(from, changes);
}
