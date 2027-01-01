import type { IAnyAggregateActorRelease } from '../aggregateActor/types.ts';
import type { IAggregateContractExtension } from '../contracts/makeAggregateContractExtension.ts';
import type { IAggregateContracts } from '../contracts/types.ts';
import type {
  IExecutionDeclarations,
  IOrdinaryExecution,
} from '../declaration/executionContracts.ts';
import type { IOwnerEvaluatedCommandHook } from '../declaration/ownerEvaluatedCommandHook.ts';
import type { IReleaseApi } from '../declaration/releaseApi.ts';
import type { IServiceSubscriptions } from '../declaration/subscriptions.ts';
import type { IOwnerReleaseLayer } from '../execution/ownerReleaseLayer.ts';
import type { makeServicePublisherSubscriptionContracts } from '../models/makeSubscriptionContracts.ts';
import type { IAnyModels } from '../models/types.ts';
import type { IAggregateApiGrant } from '../system/aggregateApiGrants.ts';

export type IAggregateReleaseIdentity<
  NAME extends string = string,
  VERSION extends number = number,
> = Readonly<{
  name: NAME;
  version: VERSION;
}>;

export type IAggregateReleaseHistory<BRANCH, REBUILD = BRANCH> =
  | { readonly branchFrom?: never; readonly rebuildFrom?: never }
  | { readonly branchFrom: BRANCH; readonly rebuildFrom?: never }
  | { readonly branchFrom?: never; readonly rebuildFrom: REBUILD };

export type IAggregateRelease<
  NAME extends string = string,
  MODELS extends IAnyModels = IAnyModels,
  ACTORS extends Record<string, IAnyAggregateActorRelease> = Record<
    string,
    IAnyAggregateActorRelease
  >,
  VERSION extends number = number,
  CONTRACTS extends IAggregateContracts = IAggregateContracts,
  EXTERNAL extends IAggregateContracts = IAggregateContracts,
  HISTORY extends IAggregateReleaseHistory<IAggregateReleaseIdentity<NAME>> =
    IAggregateReleaseHistory<IAggregateReleaseIdentity<NAME>>,
  API extends IReleaseApi = IReleaseApi,
  LAYER extends IOwnerReleaseLayer = IOwnerReleaseLayer,
  EXTENSIONS extends Readonly<Record<string, IAggregateContractExtension>> =
    Readonly<Record<string, IAggregateContractExtension>>,
  SUBSCRIPTIONS extends IServiceSubscriptions = IServiceSubscriptions,
  SCHEDULED extends IAggregateContracts = IAggregateContracts,
  ORDINARY_EXECUTION extends IOrdinaryExecution = IOrdinaryExecution,
> = {
  readonly __ordinaryExecution?: ORDINARY_EXECUTION;
  readonly subscriptions: {
    readonly [NAME in keyof SUBSCRIPTIONS]: SUBSCRIPTIONS[NAME] & {
      readonly contracts: ReturnType<
        typeof makeServicePublisherSubscriptionContracts
      >;
    };
  };
  readonly layer?: LAYER;
  readonly definition: Readonly<{ name: NAME }>;
  readonly name: NAME;
  readonly version: VERSION;
  readonly aggregateApiGrants?: readonly IAggregateApiGrant[];
  readonly api: API;
  readonly models: Readonly<MODELS>;
  readonly contracts: Readonly<CONTRACTS>;
  readonly scheduled: Readonly<SCHEDULED>;
  readonly scheduledContracts?: IAggregateContracts;
  readonly onEvaluatedCommand?: IOwnerEvaluatedCommandHook<'aggregate'>;
  readonly endSupport: readonly string[];
  readonly deprecatedContracts: readonly string[];
  readonly external: Readonly<EXTERNAL>;
  readonly extensions: Readonly<EXTENSIONS>;
  readonly actors: Readonly<ACTORS>;
} & HISTORY;

export type IAnyAggregateRelease = {
  readonly subscriptions: IAggregateRelease['subscriptions'];
  readonly layer?: IOwnerReleaseLayer;
  readonly definition: Readonly<{ name: string }>;
  readonly name: string;
  readonly version: number;
  readonly aggregateApiGrants?: readonly IAggregateApiGrant[];
  readonly api: IReleaseApi;
  readonly models: IAnyModels;
  readonly contracts: IAggregateContracts;
  readonly scheduled: IAggregateContracts;
  readonly scheduledContracts?: IAggregateContracts;
  readonly onEvaluatedCommand?: IOwnerEvaluatedCommandHook<'aggregate'>;
  readonly endSupport: readonly string[];
  readonly deprecatedContracts: readonly string[];
  readonly external: IAggregateContracts;
  readonly extensions: Readonly<Record<string, IAggregateContractExtension>>;
  readonly actors: Readonly<Record<string, IAnyAggregateActorRelease>>;
} & IAggregateReleaseHistory<
  IAggregateReleaseIdentity & IExecutionDeclarations
>;

/** All declared versions of one aggregate owner. */
export type IAggregateRegistry = Readonly<Record<number, IAnyAggregateRelease>>;
