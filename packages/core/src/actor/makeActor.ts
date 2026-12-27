import type * as Schema from 'effect/Schema';

import { AggregateActorDefinition } from '../aggregateActor/defineAggregateActor.ts';
import type { IAggregateApiDependencies } from '../contracts/aggregateApiDependencies.ts';
import type { IAssertContractOperationsInModels } from '../contracts/assertOperationsUseModels.ts';
import type { IExternalContractDefinition } from '../contracts/externalContract.ts';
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
import type {
  IActorContracts,
  IActorPublication,
  IActorRelease,
  IAddress,
  IAuthorization,
  IInitialization,
} from './types.ts';

type IDefinition = AggregateActorDefinition | ServiceActorDefinition;
type IUnauthenticated = {
  authentication?: never;
  session?: never;
  authorize?: never;
  aggregateApis?: never;
};

export type IValidActorContracts<
  CONTRACTS extends IAnyContracts,
  MODELS extends IAnyModels,
> = {
  [P in keyof CONTRACTS]: CONTRACTS[P] extends
    | { readonly external: IExternalContractDefinition }
    | { readonly agentResource: unknown }
    ? never
    : P extends CONTRACTS[P]['commandName']
      ? [IInvalidReadProjectionNames<CONTRACTS[P]['models'], MODELS>] extends [
          never,
        ]
        ? IAssertContractOperationsInModels<CONTRACTS[P], MODELS>
        : never
      : never;
};

export function makeActor<
  const DEFINITION extends IDefinition,
  const VERSION extends number,
  const DB extends IAnyQueryDbVersion,
  const SELECTIONS extends IQuerySelections,
  const K extends 'aggregate' | 'service' =
    DEFINITION extends AggregateActorDefinition ? 'aggregate' : 'service',
  const CONTRACTS extends IActorContracts<K> = {},
  const DEPRECATED extends IActorContracts<K> = {},
  const MODELS extends IAnyModels | undefined = undefined,
  const CREDENTIALS extends Schema.Codec<unknown, unknown> = Schema.Codec<
    unknown,
    unknown
  >,
  const IDENTITY extends IIdentityShape = IIdentityShape,
  const EXTRA extends IClaimsSchema = Schema.Struct<{}>,
  ACCESS extends void | Schema.JsonObject = void,
  R = never,
  const GUARDS extends Readonly<Record<string, unknown>> = {},
  const DEPENDENCIES extends IAggregateApiDependencies = {},
  const PUBLICATION extends IActorPublication | undefined = undefined,
>(
  props: {
    definition: DEFINITION;
    version: VERSION;
    db: DB;
    publishTo?: PUBLICATION;
    selections: SELECTIONS & IValidQuerySelections<DB['models'], SELECTIONS>;
    contracts?: CONTRACTS &
      IValidActorContracts<NoInfer<CONTRACTS>, DB['models']>;
    deprecated?: {
      contracts: DEPRECATED &
        IValidActorContracts<NoInfer<DEPRECATED>, DB['models']>;
    };
    guards?: GUARDS &
      IOwnerGuards<
        CONTRACTS & DEPRECATED,
        DB['models'],
        EXTRA['Type'],
        K,
        DEFINITION['name'],
        IDENTITY,
        ACCESS
      > &
      Record<Exclude<keyof GUARDS, keyof CONTRACTS | keyof DEPRECATED>, never>;
  } & (DEFINITION['name'] extends 'system'
    ? IUnauthenticated & { publishTo?: never }
    : PUBLICATION extends IActorPublication
      ? DEFINITION extends AggregateActorDefinition
        ? IUnauthenticated & {
            publishTo: PUBLICATION;
            contracts?: never;
            deprecated?: never;
            guards?: never;
          }
        : never
      : {
          authentication: IAuthentication<
            IAddress<K>,
            CREDENTIALS,
            EXTRA,
            IDENTITY
          >;
          authorize?: IAuthorization<
            K,
            DB['models'],
            IDENTITY,
            EXTRA['Type'],
            ACCESS,
            R,
            DEPENDENCIES
          >;
          session?: {
            exposedModels: MODELS;
            initialize?: IInitialization<
              K,
              DB['models'],
              IDENTITY,
              EXTRA['Type']
            >;
          };
          aggregateApis?: DEPENDENCIES;
        }),
): NoInfer<
  IActorRelease<
    K,
    DEFINITION['name'],
    VERSION,
    DB,
    MODELS,
    SELECTIONS,
    CONTRACTS,
    DEPRECATED,
    GUARDS,
    CREDENTIALS,
    IDENTITY,
    EXTRA,
    ACCESS,
    R,
    DEPENDENCIES,
    PUBLICATION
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
