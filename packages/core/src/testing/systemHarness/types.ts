import type { IAnyError } from '@zerospin/error';
import type { Effect } from 'effect';

import type { IAnyAggregateRelease } from '../../aggregate/types.ts';
import type { IAggregateSessionDefinition } from '../../aggregateSession/types.ts';
import type {
  IAggregateCommand,
  IContractFailure,
  IContractRelease,
  IInferContractResult,
  IServiceCommand,
} from '../../contracts/types.ts';
import type { ISelectionBinding } from '../../models/selectionBinding.ts';
import type { IAnyServiceRelease } from '../../service/types.ts';
import type { ISystem } from '../../system/types.ts';
import type { ISystemCommands } from '../../systemApi/bindSystemCommands.ts';
import type { ISystemApi } from '../../systemApi/ISystemApi.ts';

import type {
  IHarnessAggregateSession,
  IOpenHarnessAggregateSessionProps,
} from './harnessAggregateSession.ts';

export type ISystemHarnessCommand = IAggregateCommand | IServiceCommand;

export type ISystemHarnessApi = Pick<
  ISystemApi,
  'executeAggregateQuery' | 'executeServiceQuery'
> & {
  getAggregateApi<RELEASE extends IAnyAggregateRelease>(
    release: RELEASE,
    aggregateId: string,
  ): ISystemCommands<RELEASE['contracts']>;
  getServiceApi<RELEASE extends IAnyServiceRelease>(
    release: RELEASE,
  ): ISystemCommands<RELEASE['contracts']>;
};

export type ISystemHarnessApplicationApi = Pick<
  ISystemHarnessApi,
  'executeServiceQuery' | 'getServiceApi'
>;

type IGrantResult<
  SOURCE,
  COMMAND extends ISystemHarnessCommand,
> = SOURCE extends { readonly contracts: infer CONTRACTS }
  ? IInferContractResult<
      Extract<
        CONTRACTS[keyof CONTRACTS & COMMAND['commandName']],
        IContractRelease & { readonly version: COMMAND['contractVersion'] }
      >
    >
  : never;

type IReleaseResult<
  RELEASE,
  COMMAND extends ISystemHarnessCommand,
> = COMMAND extends { actorName: string; actorVersion: number }
  ? RELEASE extends { readonly actors: infer ACTORS }
    ? IGrantResult<
        Extract<
          ACTORS[keyof ACTORS & COMMAND['actorName']],
          {
            version: COMMAND['actorVersion'];
            authentication: unknown;
          } & (COMMAND['origin'] extends 'session'
            ? { session: object }
            : unknown)
        >,
        COMMAND
      >
    : never
  : COMMAND extends { origin: 'scheduled' }
    ? RELEASE extends { readonly scheduled: infer SCHEDULED }
      ? IGrantResult<{ readonly contracts: SCHEDULED }, COMMAND>
      : never
    : COMMAND extends { origin: 'direct' }
      ? IGrantResult<RELEASE, COMMAND>
      : never;

type IAggregateResult<
  SYSTEM extends ISystem,
  COMMAND extends IAggregateCommand,
> = {
  [NAME in keyof SYSTEM['aggregates']]: [
    NAME & COMMAND['aggregateName'],
  ] extends [never]
    ? never
    : {
        [VERSION in keyof SYSTEM['aggregates'][NAME]['releases']]: [
          VERSION & COMMAND['aggregateVersion'],
        ] extends [never]
          ? never
          : IReleaseResult<
              SYSTEM['aggregates'][NAME]['releases'][VERSION],
              COMMAND
            >;
      }[keyof SYSTEM['aggregates'][NAME]['releases']];
}[keyof SYSTEM['aggregates']];

type IServiceResult<SYSTEM extends ISystem, COMMAND extends IServiceCommand> = {
  [NAME in keyof SYSTEM['services']]: [NAME & COMMAND['serviceName']] extends [
    never,
  ]
    ? never
    : {
        [VERSION in keyof SYSTEM['services'][NAME]['releases']]: [
          VERSION & COMMAND['serviceVersion'],
        ] extends [never]
          ? never
          : IReleaseResult<
              SYSTEM['services'][NAME]['releases'][VERSION],
              COMMAND
            >;
      }[keyof SYSTEM['services'][NAME]['releases']];
}[keyof SYSTEM['services']];

/** Preserve matching result unions; an erased System registry exposes unknown. */
export type ISystemHarnessResult<
  SYSTEM extends ISystem,
  COMMAND extends ISystemHarnessCommand,
> = string extends keyof SYSTEM['aggregates'] | keyof SYSTEM['services']
  ? unknown
  : COMMAND extends IAggregateCommand
    ? IAggregateResult<SYSTEM, COMMAND>
    : COMMAND extends IServiceCommand
      ? IServiceResult<SYSTEM, COMMAND>
      : never;

type IAggregateSubscriptionEnd = Pick<
  ISelectionBinding,
  | 'aggregateName'
  | 'aggregateVersion'
  | 'aggregateId'
  | 'serviceName'
  | 'namespace'
>;
type IServiceSubscriptionEnd = Pick<
  ISelectionBinding,
  | 'serviceName'
  | 'serviceVersion'
  | 'aggregateName'
  | 'aggregateId'
  | 'namespace'
>;

export interface ISystemHarness<SYSTEM extends ISystem> {
  push<const COMMAND extends ISystemHarnessCommand>(
    command: COMMAND,
  ): Effect.Effect<ISystemHarnessResult<SYSTEM, COMMAND>, IContractFailure>;
  openAggregateSession<D extends IAggregateSessionDefinition>(
    props: IOpenHarnessAggregateSessionProps<D>,
  ): Effect.Effect<IHarnessAggregateSession<D['contracts']>, IAnyError>;
  flush(): Effect.Effect<void, IAnyError>;
  /** Stop one publisher selection for a destination Chain; flush delivers its end. */
  endAggregateSubscription(
    input: IAggregateSubscriptionEnd,
  ): Effect.Effect<void, IAnyError>;
  endServiceSubscription(
    input: IServiceSubscriptionEnd,
  ): Effect.Effect<void, IAnyError>;
  readonly systemApi: ISystemHarnessApi;
}
