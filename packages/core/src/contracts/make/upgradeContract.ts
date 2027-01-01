import type { Effect, Schema } from 'effect';

import { assertSameCoreInstance } from '../../assertSameCoreInstance.ts';
import type {
  IExistingRemovals,
  IPatch,
  IPatched,
} from '../../declaration/patchRecord.ts';
import type { IInferCommandPayload } from '../../models/types.ts';
import type { AdapterRefused } from '../AdapterRefused.ts';
import { AggregateContractRelease } from '../AggregateContractRelease.ts';
import type { IFailures } from '../failures.ts';
import type {
  IAggregateOperationDefinitions,
  IProgramServices,
  IRequiresRecordingProgram,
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
  IPayloadAdapterInput,
  IServiceContractRelease,
} from '../types.ts';

import {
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
  readonly hasSharedProgram: IHasSharedProgram<
    CALLBACKS,
    IPreviousCallbacks<C>['hasSharedProgram']
  >;
};

type IAdapterExtraKeys<OUTPUT, PAYLOAD> = OUTPUT extends object
  ? Exclude<keyof OUTPUT, keyof PAYLOAD>
  : never;

type IAdapterOutputMatches<OUTPUT, PAYLOAD> = [OUTPUT] extends [
  PAYLOAD | typeof AdapterRefused,
]
  ? [IAdapterExtraKeys<OUTPUT, PAYLOAD>] extends [never]
    ? true
    : false
  : false;

type IRequirePayloadAdapter<
  DIRECTION extends 'up' | 'down',
  SOURCE,
  DESTINATION,
> =
  IAdapterOutputMatches<SOURCE, DESTINATION> extends true
    ? unknown
    : Record<DIRECTION, unknown>;

type IExactAdapterResult<OUTPUT, PAYLOAD> = OUTPUT &
  NoInfer<
    IAdapterOutputMatches<OUTPUT, PAYLOAD> extends true ? unknown : never
  >;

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
  UP extends
    | IInferCommandPayload<IPatchedPayload<C['payload'], PATCH>>
    | typeof AdapterRefused =
    | IInferCommandPayload<IPatchedPayload<C['payload'], PATCH>>
    | typeof AdapterRefused,
  DOWN extends IContractInput<C['payload']>['payload'] | typeof AdapterRefused =
    IContractInput<C['payload']>['payload'] | typeof AdapterRefused,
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
    up?: (
      props: IPayloadAdapterInput<IContractInput<C['payload']>['payload']>,
    ) => IExactAdapterResult<
      UP,
      IInferCommandPayload<IPatchedPayload<C['payload'], PATCH>>
    >;
    down?: (
      props: IPayloadAdapterInput<
        IInferCommandPayload<IPatchedPayload<C['payload'], PATCH>>
      >,
    ) => IExactAdapterResult<DOWN, IContractInput<C['payload']>['payload']>;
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
        IRequirePayloadAdapter<
          'up',
          IContractInput<C['payload']>['payload'],
          IInferCommandPayload<IPatchedPayload<C['payload'], PATCH>>
        > &
        IRequirePayloadAdapter<
          'down',
          IInferCommandPayload<IPatchedPayload<C['payload'], PATCH>>,
          IContractInput<C['payload']>['payload']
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
    IUpgradedCallbackTypes<C, CALLBACKS, GUARD>
  > & {
    readonly external?: never;
    readonly continues?: never;
  }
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
  return constructUpgradedContractRelease(from, changes);
}
