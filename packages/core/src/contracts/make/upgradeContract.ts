import type { IAnyError } from '@zerospin/error';
import type { Effect, Schema } from 'effect';

import { assertSameCoreInstance } from '../../assertSameCoreInstance.ts';
import type {
  IExistingRemovals,
  IPatch,
  IPatched,
} from '../../declaration/patchRecord.ts';
import type { IInferCommandPayload } from '../../models/types.ts';
import type { AdapterRefused } from '../AdapterRefused.ts';
import type {
  IAgentContractBehavior,
  IAgentContractInput,
  IAgentContractRelease,
  IAgentResource,
} from '../agentContract.ts';
import { AggregateContractRelease } from '../AggregateContractRelease.ts';
import type { IFailures } from '../failures.ts';
import type {
  IAggregateOperationDefinitions,
  IProgramServices,
  IRequiresRecordingProgram,
  IServiceOperationDefinitions,
} from '../operationDefinition.ts';
import type { IPayloadHistory } from '../payloadHistory.ts';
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
} from './constructContractRelease.ts';
import type {
  ICallbackInput,
  IContractCallbacks,
  IDeclaredContractFailure,
  IEffectiveCallback,
  IEffectiveResult,
  IHasSharedProgram,
  IOnlyContractFields,
  IRequireCompatibleCallback,
  IRequireCompatibleFailure,
  IRequireProgram,
  IResultSchemaType,
  IValidProgramOutput,
} from './contractBehavior.ts';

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

type IPreviousProgramResult<C extends IContractRelease> = [
  NonNullable<C['__program']>,
] extends [never]
  ? void
  : Effect.Success<NonNullable<C['__program']>>;

type IPreviousCallbacks<C extends IContractRelease> = NonNullable<
  C['__callbackTypes']
>;

type IUpgradedResult<
  C extends IContractRelease,
  CALLBACKS,
  RESULT,
> = IEffectiveResult<CALLBACKS, RESULT, NonNullable<C['result']>>;

type IUpgradedCallbackTypes<C extends IContractRelease, CALLBACKS, GUARD> = {
  readonly guard: IEffectiveCallback<
    CALLBACKS,
    'guard',
    GUARD,
    IPreviousCallbacks<C>['guard']
  >;
  readonly guardInput: IEffectiveCallback<
    CALLBACKS,
    'guard',
    ICallbackInput<CALLBACKS, 'guard'>,
    IPreviousCallbacks<C>['guardInput']
  >;
  readonly programInput: IEffectiveCallback<
    CALLBACKS,
    'program',
    ICallbackInput<CALLBACKS, 'program'>,
    IPreviousCallbacks<C>['programInput']
  >;
  readonly hasSharedProgram: C extends {
    readonly agentResource: IAgentResource;
  }
    ? false
    : IHasSharedProgram<CALLBACKS, IPreviousCallbacks<C>['hasSharedProgram']>;
};

type ISharedInput<
  C extends IContractRelease,
  PATCH extends Record<string, IPayloadFieldDescriptor | null>,
  MODEL_PATCH extends Readonly<Record<string, IReadProjection | null>>,
  FAILURE extends IFailures,
> = IContractInput<
  IPatchedPayload<C['payload'], PATCH>,
  IProjectedReadModels<IPatchedModels<C['models'], MODEL_PATCH>>,
  [FAILURE] extends [never] ? C['failures'] : FAILURE,
  IScope<C>
>;

export function upgradeContract<
  C extends (IAggregateContractRelease | IServiceContractRelease) & {
    readonly external?: never;
    readonly agentResource?: never;
    readonly continues?: never;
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
  GUARD extends Effect.Effect<void, IContractFailure, unknown> = never,
  RESULT_SCHEMA extends Schema.Codec<unknown, unknown> | undefined =
    NonNullable<C['result']>,
  const OPERATIONS extends IPatch<IOperations<C>> = {},
  PROGRAM extends Effect.Effect<unknown, IContractFailure, unknown> = never,
  CALLBACKS extends IContractCallbacks = {},
>(
  props: {
    from: C;
    resource?: never;
    failures?: FAILURE_PATCH & IExistingRemovals<C['failures'], FAILURE_PATCH>;
    guard?: (
      input: ISharedInput<C, PATCH, MODEL_PATCH, FAILURE>,
    ) => GUARD &
      NoInfer<Effect.Effect<void, IDeclaredContractFailure<FAILURE>, unknown>>;
    models?: MODEL_PATCH &
      IAssertReadProjectionPatch<C['models'], NoInfer<MODEL_PATCH>>;
    payload?: PATCH & IExistingRemovals<C['payload'], PATCH>;
    version: NEXT_VERSION;
    up?: (props: {
      history: IPayloadHistory | undefined;
      payload: IContractInput<C['payload']>['payload'];
    }) => Effect.Effect<
      | IInferCommandPayload<IPatchedPayload<C['payload'], PATCH>>
      | typeof AdapterRefused,
      IAnyError
    >;
    down?: (props: {
      history: IPayloadHistory | undefined;
      payload: IInferCommandPayload<IPatchedPayload<C['payload'], PATCH>>;
    }) => Effect.Effect<
      IContractInput<C['payload']>['payload'] | typeof AdapterRefused,
      IAnyError
    >;
    result?: RESULT_SCHEMA;
    operations?: OPERATIONS & IExistingRemovals<C['operations'], OPERATIONS>;
    program?: (
      input: IContractProgramInput<
        ISharedInput<C, PATCH, MODEL_PATCH, FAILURE>,
        NoInfer<IUpdatedOperations<C, OPERATIONS>>
      >,
    ) => PROGRAM &
      NoInfer<
        IValidProgramOutput<
          PROGRAM,
          IUpgradedResult<C, CALLBACKS, RESULT_SCHEMA>
        > &
          IRequiresRecordingProgram<PROGRAM> &
          Effect.Effect<unknown, IDeclaredContractFailure<FAILURE>, unknown>
      >;
  } & CALLBACKS &
    NoInfer<
      IOnlyContractFields<
        CALLBACKS,
        'from' | 'resource' | 'payload' | 'up' | 'down'
      > &
        IRequireCompatibleFailure<
          'guard',
          IPreviousCallbacks<C>['guard'],
          FAILURE
        > &
        IRequireCompatibleFailure<'program', C['__program'], FAILURE> &
        IRequireCompatibleCallback<
          'guard',
          IPreviousCallbacks<C>['guardInput'],
          ISharedInput<C, PATCH, MODEL_PATCH, FAILURE>
        > &
        IRequireCompatibleCallback<
          'program',
          IPreviousCallbacks<C>['programInput'],
          IContractProgramInput<
            ISharedInput<C, PATCH, MODEL_PATCH, FAILURE>,
            NoInfer<IUpdatedOperations<C, OPERATIONS>>
          >
        > &
        IRequireProgram<
          IUpgradedResult<C, CALLBACKS, RESULT_SCHEMA>,
          IPreviousProgramResult<C>
        >
    >,
): IRelease<
  C,
  IContractRelease<
    C['commandName'],
    IPatchedPayload<C['payload'], PATCH>,
    NEXT_VERSION,
    IResultSchemaType<IUpgradedResult<C, CALLBACKS, RESULT_SCHEMA>>,
    NonNullable<C['__payloads']> &
      Record<NEXT_VERSION, IPatchedPayload<C['payload'], PATCH>>,
    IPatchedModels<C['models'], MODEL_PATCH>,
    IEffectiveCallback<
      CALLBACKS,
      'program',
      PROGRAM,
      NonNullable<C['__program']>
    >,
    | IInferContractExecutionRequirements<C>
    | IProgramServices<PROGRAM>
    | Effect.Services<GUARD>,
    FAILURE,
    NonNullable<C['__failures']> & Record<NEXT_VERSION, FAILURE>,
    IEffectiveCallback<
      CALLBACKS,
      'guard',
      Effect.Services<GUARD>,
      NonNullable<C['__guardRequirements']>
    >,
    IScope<C>,
    IUpdatedOperations<C, OPERATIONS>,
    undefined,
    IUpgradedCallbackTypes<C, CALLBACKS, GUARD>
  > & {
    readonly external?: never;
    readonly continues?: never;
  }
>;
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
  GUARD extends Effect.Effect<void, IContractFailure, unknown> = never,
  const OPERATIONS extends IPatch<IOperations<PREVIOUS>> = {},
  PROGRAM extends Effect.Effect<unknown, IContractFailure, unknown> = never,
  CALLBACKS extends IContractCallbacks = {},
  INPUT = IAgentContractInput<
    PREVIOUS['agentResource'],
    IPatchedModels<PREVIOUS['models'], MODEL_PATCH>,
    FAILURE,
    IScope<PREVIOUS>
  >,
  PROGRAM_INPUT = IContractProgramInput<
    INPUT,
    IUpdatedOperations<PREVIOUS, OPERATIONS>
  >,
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
    GUARD,
    IUpdatedOperations<PREVIOUS, OPERATIONS>,
    PROGRAM,
    IScope<PREVIOUS>,
    IUpgradedResult<PREVIOUS, CALLBACKS, RESULT_SCHEMA>,
    IPreviousProgramResult<PREVIOUS>,
    FAILURE_PATCH & IExistingRemovals<PREVIOUS['failures'], FAILURE_PATCH>,
    INPUT
  > &
    CALLBACKS &
    NoInfer<
      IOnlyContractFields<
        CALLBACKS,
        'from' | 'resource' | 'payload' | 'up' | 'down'
      > &
        IRequireCompatibleFailure<
          'guard',
          IPreviousCallbacks<PREVIOUS>['guard'],
          FAILURE
        > &
        IRequireCompatibleFailure<'program', PREVIOUS['__program'], FAILURE> &
        IRequireCompatibleCallback<
          'guard',
          IPreviousCallbacks<PREVIOUS>['guardInput'],
          INPUT
        > &
        IRequireCompatibleCallback<
          'program',
          IPreviousCallbacks<PREVIOUS>['programInput'],
          PROGRAM_INPUT
        >
    >,
): IRelease<
  PREVIOUS,
  IAgentContractRelease<
    PREVIOUS['commandName'],
    PREVIOUS['agentResource'],
    VERSION,
    IPatchedModels<PREVIOUS['models'], MODEL_PATCH>,
    FAILURE,
    IUpgradedResult<PREVIOUS, CALLBACKS, RESULT_SCHEMA>,
    IEffectiveCallback<
      CALLBACKS,
      'guard',
      Effect.Services<GUARD>,
      NonNullable<PREVIOUS['__guardRequirements']>
    >,
    IUpdatedOperations<PREVIOUS, OPERATIONS>,
    IEffectiveCallback<
      CALLBACKS,
      'program',
      PROGRAM,
      NonNullable<PREVIOUS['__program']>
    >,
    IScope<PREVIOUS>,
    PREVIOUS,
    IUpgradedCallbackTypes<PREVIOUS, CALLBACKS, GUARD>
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
