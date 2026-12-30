import type { IAnyAggregateActorRelease } from '../aggregateActor/types.ts';
import type { IAggregateContractExtension } from '../contracts/makeAggregateContractExtension.ts';
import type { IAggregateContracts } from '../contracts/types.ts';
import type { IReleaseApi } from '../declaration/releaseApi.ts';
import type { IOwnerReleaseLayer } from '../execution/ownerReleaseLayer.ts';
import type { ISubscriptionGroups } from '../models/selectionModels.ts';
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
  SUBSCRIPTIONS extends ISubscriptionGroups = ISubscriptionGroups,
  SOURCES extends object = object,
> = {
  readonly subscriptions: SUBSCRIPTIONS;
  readonly __subscriptionSources?: SOURCES;
  readonly layer?: LAYER;
  readonly definition: Readonly<{ name: NAME }>;
  readonly name: NAME;
  readonly version: VERSION;
  readonly aggregateApiGrants?: readonly IAggregateApiGrant[];
  readonly api: API;
  readonly models: Readonly<MODELS>;
  readonly contracts: Readonly<CONTRACTS>;
  readonly external: Readonly<EXTERNAL>;
  readonly extensions: Readonly<EXTENSIONS>;
  readonly actors: Readonly<ACTORS>;
} & HISTORY;

export type IAnyAggregateRelease = {
  readonly subscriptions: ISubscriptionGroups;
  readonly __subscriptionSources?: object;
  readonly layer?: IOwnerReleaseLayer;
  readonly definition: Readonly<{ name: string }>;
  readonly name: string;
  readonly version: number;
  readonly aggregateApiGrants?: readonly IAggregateApiGrant[];
  readonly api: IReleaseApi;
  readonly models: IAnyModels;
  readonly contracts: IAggregateContracts;
  readonly external: IAggregateContracts;
  readonly extensions: Readonly<Record<string, IAggregateContractExtension>>;
  readonly actors: Readonly<Record<string, IAnyAggregateActorRelease>>;
} & IAggregateReleaseHistory<IAggregateReleaseIdentity>;

/** All declared versions of one aggregate owner. */
export type IAggregateRegistry = Readonly<Record<number, IAnyAggregateRelease>>;
