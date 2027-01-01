import type { IServiceContractExtension } from '../contracts/makeServiceContractExtension.ts';
import type { IServiceContracts } from '../contracts/types.ts';
import type {
  IExecutionDeclarations,
  IOrdinaryExecution,
} from '../declaration/executionContracts.ts';
import type { IOwnerEvaluatedCommandHook } from '../declaration/ownerEvaluatedCommandHook.ts';
import type { IReleaseApi } from '../declaration/releaseApi.ts';
import type { IAggregateSubscriptions } from '../declaration/subscriptions.ts';
import type { IOwnerReleaseLayer } from '../execution/ownerReleaseLayer.ts';
import type { makeAggregatePublisherSubscriptionContracts } from '../models/makeSubscriptionContracts.ts';
import type { IAnyModels } from '../models/types.ts';
import type { IAnyServiceActorRelease } from '../serviceActor/types.ts';
import type { IAggregateApiGrant } from '../system/aggregateApiGrants.ts';

export type IServiceReleaseIdentity<
  NAME extends string = string,
  VERSION extends number = number,
> = Readonly<{
  name: NAME;
  version: VERSION;
}>;

export type IServiceReleaseHistory<BRANCH, REBUILD = BRANCH> =
  | { readonly branchFrom?: never; readonly rebuildFrom?: never }
  | { readonly branchFrom: BRANCH; readonly rebuildFrom?: never }
  | { readonly branchFrom?: never; readonly rebuildFrom: REBUILD };

export type IServiceRelease<
  NAME extends string = string,
  MODELS extends IAnyModels = IAnyModels,
  CONTRACTS extends IServiceContracts = IServiceContracts,
  ACTORS extends Record<string, IAnyServiceActorRelease> = Record<
    string,
    IAnyServiceActorRelease
  >,
  VERSION extends number = number,
  EXTERNAL extends IServiceContracts = IServiceContracts,
  HISTORY extends IServiceReleaseHistory<IServiceReleaseIdentity<NAME>> =
    IServiceReleaseHistory<IServiceReleaseIdentity<NAME>>,
  API extends IReleaseApi = IReleaseApi,
  LAYER extends IOwnerReleaseLayer = IOwnerReleaseLayer,
  EXTENSIONS extends Readonly<Record<string, IServiceContractExtension>> =
    Readonly<Record<string, IServiceContractExtension>>,
  SUBSCRIPTIONS extends IAggregateSubscriptions = IAggregateSubscriptions,
  SCHEDULED extends IServiceContracts = IServiceContracts,
  ORDINARY_EXECUTION extends IOrdinaryExecution = IOrdinaryExecution,
> = {
  readonly __ordinaryExecution?: ORDINARY_EXECUTION;
  readonly subscriptions: {
    readonly [NAME in keyof SUBSCRIPTIONS]: SUBSCRIPTIONS[NAME] & {
      readonly contracts: ReturnType<
        typeof makeAggregatePublisherSubscriptionContracts
      >;
    };
  };
  readonly aggregateApiGrants?: readonly IAggregateApiGrant[];
  readonly api: API;
  readonly extensions: Readonly<EXTENSIONS>;
  readonly actors: Readonly<ACTORS>;
  readonly layer?: LAYER;
  readonly definition: Readonly<{ name: NAME }>;
  readonly name: NAME;
  readonly version: VERSION;
  readonly models: Readonly<MODELS>;
  readonly contracts: Readonly<CONTRACTS>;
  readonly scheduled: Readonly<SCHEDULED>;
  readonly scheduledContracts?: IServiceContracts;
  readonly onEvaluatedCommand?: IOwnerEvaluatedCommandHook<'service'>;
  readonly endSupport: readonly string[];
  readonly deprecatedContracts: readonly string[];
  readonly external: Readonly<EXTERNAL>;
} & HISTORY;
export type IAnyServiceRelease = {
  readonly subscriptions: IServiceRelease['subscriptions'];
  readonly aggregateApiGrants?: readonly IAggregateApiGrant[];
  readonly api: IReleaseApi;
  readonly extensions: Readonly<Record<string, IServiceContractExtension>>;
  readonly actors: Readonly<Record<string, IAnyServiceActorRelease>>;
  readonly layer?: IOwnerReleaseLayer;
  readonly definition: Readonly<{ name: string }>;
  readonly name: string;
  readonly version: number;
  readonly models: IAnyModels;
  readonly contracts: IServiceContracts;
  readonly scheduled: IServiceContracts;
  readonly scheduledContracts?: IServiceContracts;
  readonly onEvaluatedCommand?: IOwnerEvaluatedCommandHook<'service'>;
  readonly endSupport: readonly string[];
  readonly deprecatedContracts: readonly string[];
  readonly external: IServiceContracts;
} & IServiceReleaseHistory<IServiceReleaseIdentity & IExecutionDeclarations>;

export type IServiceRegistry = Readonly<Record<number, IAnyServiceRelease>>;
