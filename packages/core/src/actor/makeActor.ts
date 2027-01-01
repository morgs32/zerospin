import type { IInferPortableRow } from '@zerospin/shapes';
import type * as Schema from 'effect/Schema';

import { AggregateActorDefinition } from '../aggregateActor/defineAggregateActor.ts';
import type { IAggregateApiDependencies } from '../contracts/aggregateApiDependencies.ts';
import type { IAssertContractOperationsInModels } from '../contracts/assertOperationsUseModels.ts';
import type { IExternalContractDefinition } from '../contracts/externalContract.ts';
import type { ILocalOperations } from '../contracts/operationDefinition.ts';
import type { IOwnerGuards } from '../contracts/ownerGuards.ts';
import type { IInvalidReadProjectionNames } from '../contracts/readProjection.ts';
import type { IAnyContracts } from '../contracts/types.ts';
import type { IIdentityShape } from '../identity/makeIdentity.ts';
import type { IAuthentication, IClaimsSchema } from '../identity/types.ts';
import type {
  IAnyQueryDbVersion,
  IQuerySelections,
  IValidQuerySelections,
} from '../models/make/makeQueryDbVersion.ts';
import type { IAnyModels } from '../models/types.ts';
import { ServiceActorDefinition } from '../serviceActor/defineServiceActor.ts';

import {
  constructAggregateActor,
  constructServiceActor,
} from './constructActor.ts';
import type { IActorActivity } from './evaluatedCommandHook.ts';
import type {
  IAccessFacts,
  IAccessSchema,
  IActorContracts,
  IActorRelease,
  IAddress,
  IAnyActorRelease,
  IAuthorization,
  IInitialization,
  ILocalAuthorization,
  IOwnerWideActor,
  IValidAuthorizationOutput,
} from './types.ts';

type IDefinition = AggregateActorDefinition | ServiceActorDefinition;
type IUnauthenticated = {
  authentication?: never;
  membership?: never;
  session?: never;
  authorize?: never;
  accessSchema?: never;
  aggregateApis?: never;
};

export type IValidActorContracts<
  CONTRACTS extends IAnyContracts,
  MODELS extends IAnyModels,
> = {
  [P in keyof CONTRACTS]: CONTRACTS[P] extends
    | { readonly external: IExternalContractDefinition }
    | { readonly agentResource: unknown }
    | { readonly continues: unknown }
    ? never
    : P extends CONTRACTS[P]['commandName']
      ? [IInvalidReadProjectionNames<CONTRACTS[P]['models'], MODELS>] extends [
          never,
        ]
        ? IAssertContractOperationsInModels<CONTRACTS[P], MODELS>
        : never
      : never;
};

type IActorReleaseHook<K extends 'aggregate' | 'service'> =
  IAnyActorRelease<K>['onEvaluatedCommand'];

export function makeActor<
  const DEFINITION extends IDefinition,
  const VERSION extends number,
  const DB extends IAnyQueryDbVersion,
  const OWNED extends IAnyModels,
  const OPERATIONS extends ILocalOperations,
  const IDENTITY extends IIdentityShape,
  const K extends 'aggregate' | 'service' =
    DEFINITION extends AggregateActorDefinition ? 'aggregate' : 'service',
  const SCHEDULES extends IActorContracts<K> = {},
>(
  props: {
    definition: DEFINITION &
      (DEFINITION['name'] extends 'system' ? never : unknown);
    version: VERSION;
    db: DB;
    selections: Record<string, never>;
    ownerWide: {
      identityShape: IDENTITY &
        (keyof IDENTITY extends never ? never : unknown);
      identity: IInferPortableRow<NoInfer<IDENTITY>> & Schema.JsonObject;
    };
  } & IActorActivity<
    K,
    DB['models'],
    IDENTITY,
    undefined,
    OWNED,
    OPERATIONS,
    SCHEDULES
  >,
): IActorRelease<
  K,
  DEFINITION['name'],
  VERSION,
  DB,
  undefined,
  {},
  {},
  {},
  {},
  never,
  IDENTITY,
  Schema.Struct<{}>,
  undefined,
  never,
  {},
  never,
  undefined,
  OWNED
> & {
  readonly ownerWide: IOwnerWideActor<IDENTITY>;
  readonly scheduledContracts?: SCHEDULES;
};

export function makeActor<
  const DEFINITION extends IDefinition,
  const VERSION extends number,
  const DB extends IAnyQueryDbVersion,
  const SELECTIONS extends IQuerySelections,
  const K extends 'aggregate' | 'service' =
    DEFINITION extends AggregateActorDefinition ? 'aggregate' : 'service',
  const CONTRACTS extends IActorContracts<K> = {},
  const MODELS extends IAnyModels | undefined = undefined,
  const CREDENTIALS extends Schema.Codec<unknown, unknown> = never,
  const IDENTITY extends IIdentityShape = IIdentityShape,
  const EXTRA extends IClaimsSchema = Schema.Struct<{}>,
  const ACCESS extends IAccessSchema | undefined = undefined,
  const GUARDS extends Readonly<Record<string, unknown>> = {},
  AUTHORIZE = unknown,
  INITIALIZE = unknown,
  const OWNED extends IAnyModels = {},
  const OPERATIONS extends ILocalOperations = {},
  const SCHEDULES extends IActorContracts<K> = {},
>(
  props: {
    definition: DEFINITION &
      (DEFINITION['name'] extends 'system' ? never : unknown);
    version: VERSION;
    db: DB;
    exposedModels?: MODELS;
    selections: SELECTIONS & IValidQuerySelections<DB['models'], SELECTIONS>;
    contracts?: CONTRACTS &
      IValidActorContracts<
        NoInfer<CONTRACTS>,
        Omit<DB['models'], keyof NoInfer<OWNED>>
      >;
    guards?: GUARDS &
      IOwnerGuards<
        CONTRACTS,
        Omit<DB['models'], keyof NoInfer<OWNED>>,
        EXTRA['Type'],
        K,
        IDENTITY,
        IAccessFacts<NoInfer<ACCESS>>
      > &
      Record<Exclude<keyof GUARDS, keyof CONTRACTS>, never>;
  } & ({
    subscribable?: never;
    membership?: Exclude<keyof DB['models'], keyof NoInfer<OWNED>> & string;
    authentication: IAuthentication<IAddress<K>, CREDENTIALS, EXTRA, IDENTITY>;
    accessSchema?: ACCESS;
    authorize: AUTHORIZE &
      ILocalAuthorization<
        K,
        Omit<DB['models'], keyof NoInfer<OWNED>>,
        IDENTITY,
        IAccessFacts<NoInfer<ACCESS>>
      >;
    aggregateApis?: never;
  } & IActorActivity<
    K,
    DB['models'],
    IDENTITY,
    NoInfer<ACCESS>,
    OWNED,
    OPERATIONS,
    SCHEDULES
  > & {
      onEvaluatedCommand: NonNullable<
        IActorActivity<
          K,
          DB['models'],
          IDENTITY,
          NoInfer<ACCESS>,
          OWNED,
          OPERATIONS,
          SCHEDULES
        >['onEvaluatedCommand']
      >;
    } & NoInfer<IValidAuthorizationOutput<AUTHORIZE, ACCESS>> &
    (ACCESS extends IAccessSchema ? { authorize: unknown } : unknown) &
    (
      | { session?: never; exposedModels?: never }
      | {
          exposedModels: IAnyModels;
          session: {
            initialize?: INITIALIZE &
              IInitialization<
                K,
                Omit<DB['models'], keyof NoInfer<OWNED>>,
                IDENTITY,
                EXTRA['Type']
              >;
          };
        }
    )),
): NoInfer<
  IActorRelease<
    K,
    DEFINITION['name'],
    VERSION,
    DB,
    MODELS,
    SELECTIONS,
    CONTRACTS,
    {},
    GUARDS,
    CREDENTIALS,
    IDENTITY,
    EXTRA,
    ACCESS,
    never,
    {},
    | (unknown extends AUTHORIZE ? never : 'authorize')
    | (unknown extends INITIALIZE ? never : 'initialize'),
    undefined,
    OWNED
  > & {
    readonly scheduledContracts?: SCHEDULES;
    readonly onEvaluatedCommand: NonNullable<IActorReleaseHook<K>>;
  }
>;
export function makeActor<
  const DEFINITION extends IDefinition,
  const VERSION extends number,
  const DB extends IAnyQueryDbVersion,
  const SELECTIONS extends IQuerySelections,
  const K extends 'aggregate' | 'service' =
    DEFINITION extends AggregateActorDefinition ? 'aggregate' : 'service',
  const CONTRACTS extends IActorContracts<K> = {},
  const MODELS extends IAnyModels | undefined = undefined,
  const CREDENTIALS extends Schema.Codec<unknown, unknown> = never,
  const IDENTITY extends IIdentityShape = IIdentityShape,
  const EXTRA extends IClaimsSchema = Schema.Struct<{}>,
  const ACCESS extends IAccessSchema | undefined = undefined,
  R = never,
  const GUARDS extends Readonly<Record<string, unknown>> = {},
  const DEPENDENCIES extends IAggregateApiDependencies = {},
  AUTHORIZE = unknown,
  INITIALIZE = unknown,
  const SUBSCRIBABLE extends true | undefined = undefined,
>(
  props: {
    definition: DEFINITION &
      (DEFINITION['name'] extends 'system' ? never : unknown);
    version: VERSION;
    db: DB;
    exposedModels?: MODELS;
    selections: SELECTIONS & IValidQuerySelections<DB['models'], SELECTIONS>;
    contracts?: CONTRACTS &
      IValidActorContracts<NoInfer<CONTRACTS>, DB['models']>;
    guards?: GUARDS &
      IOwnerGuards<
        CONTRACTS,
        DB['models'],
        EXTRA['Type'],
        K,
        IDENTITY,
        IAccessFacts<NoInfer<ACCESS>>
      > &
      Record<Exclude<keyof GUARDS, keyof CONTRACTS>, never>;
  } & (
    | (IUnauthenticated & {
        exposedModels: IAnyModels;
        subscribable?: SUBSCRIBABLE;
        contracts?: never;
        guards?: never;
      })
    | ({
        subscribable?: never;
        membership?: keyof DB['models'] & string;
        authentication: IAuthentication<
          IAddress<K>,
          CREDENTIALS,
          EXTRA,
          IDENTITY
        >;
        accessSchema?: ACCESS;
        authorize?: AUTHORIZE &
          IAuthorization<
            K,
            DB['models'],
            IDENTITY,
            EXTRA['Type'],
            IAccessFacts<NoInfer<ACCESS>>,
            R,
            DEPENDENCIES
          >;
        aggregateApis?: DEPENDENCIES;
        onEvaluatedCommand?: never;
      } & NoInfer<IValidAuthorizationOutput<AUTHORIZE, ACCESS>> &
        (ACCESS extends IAccessSchema ? { authorize: unknown } : unknown) &
        (
          | { session?: never; exposedModels?: never }
          | {
              exposedModels: IAnyModels;
              session: {
                initialize?: INITIALIZE &
                  IInitialization<K, DB['models'], IDENTITY, EXTRA['Type']>;
              };
            }
        ))
  ),
): NoInfer<
  IActorRelease<
    K,
    DEFINITION['name'],
    VERSION,
    DB,
    MODELS,
    SELECTIONS,
    CONTRACTS,
    {},
    GUARDS,
    CREDENTIALS,
    IDENTITY,
    EXTRA,
    ACCESS,
    R,
    DEPENDENCIES,
    | (unknown extends AUTHORIZE ? never : 'authorize')
    | (unknown extends INITIALIZE ? never : 'initialize'),
    SUBSCRIBABLE
  >
>;
export function makeActor(input: { definition: IDefinition }): unknown {
  const { definition, ...props } = input;
  if (definition instanceof AggregateActorDefinition) {
    return constructAggregateActor(definition.name, props);
  }
  if (definition instanceof ServiceActorDefinition) {
    return constructServiceActor(definition.name, props);
  }
  throw new Error('A canonical Actor definition is required');
}
