import type { IAnyError } from '@zerospin/error';
import type { IInferDecodedRow } from '@zerospin/shapes';
import type { Effect, Schema } from 'effect';

import type { ActorAccessDenied } from '../actor/ActorAccessDenied.ts';
import type {
  IAggregateApiDependencies,
  IBoundAggregateApis,
} from '../contracts/aggregateApiDependencies.ts';
import type { IContractReadDb } from '../contracts/make/makeContractReadDb.ts';
import type {
  ILocalOperations,
  IRecordsOperation,
} from '../contracts/operationDefinition.ts';
import type { IAnyOwnerGuard } from '../contracts/ownerGuards.ts';
import type {
  IAggregateContracts,
  IAnyContracts,
  IContractRelease,
  IInferContractExecutionRequirements,
  IServiceContracts,
} from '../contracts/types.ts';
import type {
  actorIdentityClaims,
  aggregateIdentityClaims,
} from '../identity/actorClaimsSchema.ts';
import type { IIdentityBindings } from '../identity/IdentityBindingsSchema.ts';
import type { IIdentityShape } from '../identity/makeIdentity.ts';
import type { IAuthentication, IClaimsSchema } from '../identity/types.ts';
import type {
  IAnyQueryDbVersion,
  ICapturedSelections,
  IQuerySelections,
  ISelection,
} from '../models/make/makeQueryDbVersion.ts';
import type { IAnyModels } from '../models/types.ts';

export type IOwnerWideActor<IDENTITY extends IIdentityShape = IIdentityShape> =
  {
    readonly identityShape: IDENTITY;
    readonly identity: Readonly<Schema.JsonObject>;
  };

export type IAddress<K> = K extends 'aggregate' ? { aggregateId: string } : {};
export type IAccessSchema = Schema.Struct<
  Readonly<Record<string, Schema.Codec<Schema.Json, unknown>>>
>;
export type IAccessFacts<ACCESS> = ACCESS extends IAccessSchema
  ? ACCESS['Type']
  : void;
// Effect's void success type also accepts value-producing Effects. Check the
// authored success value directly so an undeclared record cannot be discarded.
export type IValidAuthorizationOutput<AUTHORIZE, ACCESS> = AUTHORIZE extends (
  ...args: never[]
) => infer RESULT
  ? [Effect.Success<RESULT>] extends [IAccessFacts<ACCESS>]
    ? unknown
    : { authorize: never }
  : unknown;
export type IActorContracts<K> = K extends 'aggregate'
  ? IAggregateContracts
  : IServiceContracts;
type IPolicyInputs<
  K,
  MODELS extends IAnyModels,
  IDENTITY extends IIdentityShape,
  CLAIMS,
> = IAddress<K> & {
  identity: IInferDecodedRow<IDENTITY>;
  claims: CLAIMS;
  db: IContractReadDb<MODELS>;
};
export type IAuthorization<
  K,
  MODELS extends IAnyModels,
  IDENTITY extends IIdentityShape,
  CLAIMS,
  ACCESS,
  R,
  DEPENDENCIES extends IAggregateApiDependencies = {},
> = (
  props: IPolicyInputs<K, MODELS, IDENTITY, CLAIMS> & {
    aggregateApis: IBoundAggregateApis<DEPENDENCIES>;
  },
) => Effect.Effect<ACCESS, IAnyError | ActorAccessDenied, R>;

export type ILocalAuthorization<
  K,
  MODELS extends IAnyModels,
  IDENTITY extends IIdentityShape,
  ACCESS,
> = (
  props: IAddress<K> & {
    identity: IInferDecodedRow<IDENTITY>;
    db: IContractReadDb<MODELS>;
  },
) => Effect.Effect<ACCESS, IAnyError | ActorAccessDenied>;

export type IInitialization<
  K,
  MODELS extends IAnyModels,
  IDENTITY extends IIdentityShape,
  CLAIMS,
> = {
  readonly command: IActorContracts<K>[string];
  readonly payload: (
    props: IPolicyInputs<K, MODELS, IDENTITY, CLAIMS>,
  ) => Effect.Effect<unknown, IAnyError>;
};

export type IActorRelease<
  K extends 'aggregate' | 'service',
  NAME extends string,
  VERSION extends number,
  DB extends IAnyQueryDbVersion,
  MODELS extends IAnyModels | undefined,
  SELECTIONS extends IQuerySelections,
  CONTRACTS extends IAnyContracts,
  HISTORY extends IAnyContracts,
  GUARDS extends Readonly<Record<string, unknown>>,
  CREDENTIALS extends Schema.Codec<unknown, unknown>,
  IDENTITY extends IIdentityShape,
  EXTRA extends IClaimsSchema,
  ACCESS extends IAccessSchema | undefined,
  R,
  DEPENDENCIES extends IAggregateApiDependencies,
  POLICIES extends 'authorize' | 'initialize',
  SUBSCRIBABLE extends true | undefined,
  OWNED extends IAnyModels = {},
> = {
  readonly kind: K;
  readonly name: NAME;
  readonly version: VERSION;
  readonly db: DB;
  readonly ownedModels?: OWNED;
  readonly selections: SELECTIONS;
  readonly capturedSelections: ICapturedSelections<DB['models'], SELECTIONS>;
  readonly contracts: CONTRACTS;
  readonly historicalContracts: HISTORY;
  readonly guards: {
    readonly [P in keyof GUARDS]: Extract<GUARDS[P], IAnyOwnerGuard>;
  };
  readonly __contractRequirements?: IInferContractExecutionRequirements<
    CONTRACTS[keyof CONTRACTS]
  >;
} & (MODELS extends IAnyModels ? { readonly exposedModels: MODELS } : {}) &
  (SUBSCRIBABLE extends true ? { readonly subscribable: true } : {}) &
  ([CREDENTIALS] extends [never]
    ? {}
    : {
        readonly membership?: keyof DB['models'] & string;
        readonly authentication: IAuthentication<
          IAddress<K>,
          CREDENTIALS,
          EXTRA,
          IDENTITY
        >;
        readonly claimsSchema: K extends 'aggregate'
          ? ReturnType<typeof aggregateIdentityClaims<IDENTITY, EXTRA>>
          : ReturnType<typeof actorIdentityClaims<IDENTITY, EXTRA>>;
        readonly identityBindings: IIdentityBindings;
        readonly accessSchema: ACCESS;
        readonly authorize: IAuthorization<
          K,
          Omit<DB['models'], keyof OWNED>,
          IDENTITY,
          EXTRA['Type'],
          IAccessFacts<ACCESS>,
          R,
          DEPENDENCIES
        >;
        readonly aggregateApis?: DEPENDENCIES;
        readonly __authorizeRequirements?: R;
        readonly __authoredPolicies?: POLICIES;
        readonly session: MODELS extends IAnyModels
          ? {
              readonly initialize?: IInitialization<
                K,
                Omit<DB['models'], keyof OWNED>,
                IDENTITY,
                EXTRA['Type']
              >;
            }
          : undefined;
      });

/** Runtime lookup erases individual callback inputs after the declaration has been checked. */
export type IAnyActorRelease<K extends 'aggregate' | 'service'> = {
  readonly kind: K;
  readonly name: string;
  readonly version: number;
  readonly db: IAnyQueryDbVersion;
  readonly ownedModels?: IAnyModels;
  readonly scheduledContracts?: IActorContracts<K>;
  readonly operations?: ILocalOperations;
  readonly onEvaluatedCommand?: {
    bivarianceHack(
      props: unknown,
    ): Effect.Effect<void, unknown, IRecordsOperation>;
  }['bivarianceHack'];
  readonly selections: IQuerySelections;
  readonly capturedSelections: Readonly<Record<string, ISelection>>;
  readonly contracts: IActorContracts<K>;
  readonly historicalContracts: IActorContracts<K>;
  readonly guards: Readonly<Record<string, IAnyOwnerGuard | undefined>>;
  readonly __contractRequirements?: unknown;
  readonly exposedModels?: IAnyModels;
  readonly subscribable?: true;
  readonly ownerWide?: IOwnerWideActor;
  readonly membership?: string;
  readonly authentication?: IAuthentication<
    IAddress<K>,
    Schema.Codec<unknown, unknown>,
    IClaimsSchema,
    IIdentityShape
  >;
  readonly claimsSchema?: IClaimsSchema;
  readonly identityBindings?: IIdentityBindings;
  readonly session?:
    | {
        readonly initialize?: {
          readonly command: IContractRelease;
          readonly payload: {
            bivarianceHack(props: unknown): Effect.Effect<unknown, IAnyError>;
          }['bivarianceHack'];
        };
      }
    | undefined;
  readonly aggregateApis?: IAggregateApiDependencies;
  readonly accessSchema?: IAccessSchema | undefined;
  readonly authorize?: {
    bivarianceHack(
      props: unknown,
    ): Effect.Effect<
      void | Schema.JsonObject,
      IAnyError | ActorAccessDenied,
      unknown
    >;
  }['bivarianceHack'];
  readonly __authorizeRequirements?: unknown;
  readonly __authoredPolicies?: 'authorize' | 'initialize';
};
