import type { IAnyError } from '@zerospin/error';
import type { Effect } from 'effect';

import type { IAggregateSessionDefinition } from '../../aggregateSession/types.ts';
import type {
  IAggregateCommand,
  IContractFailure,
  IContractRelease,
  IInferContractResult,
  IServiceCommand,
} from '../../contracts/types.ts';
import type { IAnyServiceRelease } from '../../service/types.ts';
import type { IAnyServiceActorRelease } from '../../serviceActor/types.ts';
import type { ISystem } from '../../system/types.ts';
import type { ITrustedActors } from '../../systemApi/bindActors.ts';
import type { ISystemApi } from '../../systemApi/ISystemApi.ts';

import type {
  IHarnessAggregateSession,
  IOpenHarnessAggregateSessionProps,
} from './harnessAggregateSession.ts';

export type ISystemHarnessCommand = IAggregateCommand | IServiceCommand;

export type ISystemHarnessApi = Pick<
  ISystemApi,
  'executeAggregateQuery' | 'executeServiceQuery'
>;

export type ISystemHarnessApplicationApi = Pick<
  ISystemApi,
  'executeServiceQuery'
> & {
  getServiceApi<
    R extends IAnyServiceRelease & {
      actors: { system: IAnyServiceActorRelease };
    },
  >(
    release: R,
  ): { actors: ITrustedActors<{ system: R['actors']['system'] }> };
};

type IReleaseResult<
  RELEASE,
  COMMAND extends ISystemHarnessCommand,
> = RELEASE extends { readonly contracts: infer CONTRACTS }
  ? {
      [NAME in keyof CONTRACTS]: [NAME & COMMAND['commandName']] extends [never]
        ? never
        : CONTRACTS[NAME] extends IContractRelease
          ? IInferContractResult<CONTRACTS[NAME]>
          : never;
    }[keyof CONTRACTS]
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

export interface ISystemHarness<SYSTEM extends ISystem> {
  push<COMMAND extends ISystemHarnessCommand>(
    command: COMMAND,
  ): Effect.Effect<ISystemHarnessResult<SYSTEM, COMMAND>, IContractFailure>;
  openAggregateSession<D extends IAggregateSessionDefinition>(
    props: IOpenHarnessAggregateSessionProps<D>,
  ): Effect.Effect<IHarnessAggregateSession<D['contracts']>, IAnyError>;
  flush(): Effect.Effect<void, IAnyError>;
  readonly systemApi: ISystemHarnessApi;
}
