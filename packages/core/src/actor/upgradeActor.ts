import type { IInferDecodedRow } from '@zerospin/shapes';
import type * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';
import type { Sum } from 'type-fest';

import type { IAnyAggregateActorRelease } from '../aggregateActor/types.ts';
import type { IAggregateApiDependencies } from '../contracts/aggregateApiDependencies.ts';
import type { DownAdapterRefused } from '../contracts/DownAdapterRefused.ts';
import type { ILocalOperations } from '../contracts/operationDefinition.ts';
import {
  assertInheritedGuardInputs,
  type IGuardAccessFields,
  type IOwnerGuards,
} from '../contracts/ownerGuards.ts';
import {
  patchRecord,
  type IExistingRemovals,
  type IKeyedChanges,
  type IPatch,
  type IPatched,
} from '../declaration/patchRecord.ts';
import type { IIdentityShape } from '../identity/makeIdentity.ts';
import type { IAuthentication, IClaimsSchema } from '../identity/types.ts';
import { isModel } from '../models/make/makeModel.ts';
import {
  makeQueryDbVersion,
  type IAnyQueryDbVersion,
  type IQueryDbVersion,
  type IQuerySelections,
  type IValidQuerySelections,
} from '../models/make/makeQueryDbVersion.ts';
import type { IAnyModels } from '../models/types.ts';
import type { IAnyServiceActorRelease } from '../serviceActor/types.ts';

import { ActorAdapters, actorUpgrades } from './adaptActorFacts.ts';
import {
  AggregateActorReleaseSchema,
  constructAggregateActor,
  constructServiceActor,
  ServiceActorReleaseSchema,
} from './constructActor.ts';
import type { IActorActivity } from './evaluatedCommandHook.ts';
import type { IValidActorContracts } from './makeActor.ts';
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
  IValidAuthorizationOutput,
} from './types.ts';
import type { IHistoricalFields } from './Unrecorded.ts';

type IActor = IAnyAggregateActorRelease | IAnyServiceActorRelease;
type IUpgradeOwnerModels<
  ACTOR extends IActor,
  DB extends IAnyQueryDbVersion,
  OWNED extends IAnyModels,
> = Omit<
  DB['models'],
  keyof NonNullable<ACTOR['ownedModels']> | keyof NoInfer<OWNED>
>;
type IUpdatedDb<
  ACTOR extends IActor,
  M extends IPatch<IAnyModels>,
> = keyof M extends never
  ? ACTOR['db']
  : IQueryDbVersion<
      IPatched<
        ACTOR['db']['models'],
        {
          [K in keyof M as M[K] extends null
            ? never
            : K extends keyof ACTOR['db']['models']
              ? M[K] extends { version: ACTOR['db']['models'][K]['version'] }
                ? never
                : K
              : K]: M[K];
        }
      >
    >;

type IExposed<ACTOR extends IActor> = ACTOR extends {
  exposedModels: infer M extends IAnyModels;
}
  ? M
  : {};
type ILogin<ACTOR extends IActor> = NonNullable<ACTOR['authentication']>;
type IHistoricalFacts<
  IDENTITY extends IIdentityShape,
  CLAIMS extends IClaimsSchema,
  ACCESS,
> = {
  identity: IInferDecodedRow<IDENTITY>;
  claims: CLAIMS['Type'];
  access: ACCESS extends IAccessSchema ? ACCESS['Type'] : {};
};
type IPreviousFacts<ACTOR extends IActor> = IHistoricalFacts<
  ILogin<ACTOR>['identity'],
  NonNullable<ILogin<ACTOR>['claimsSchema']>,
  ACTOR['accessSchema']
>;
type IFactRecord = { identity: unknown; claims: unknown; access: unknown };
type IRequiredFactAdapters<FROM extends IFactRecord, TO extends IFactRecord> = {
  [K in 'identity' | 'access']: [FROM[K]] extends [TO[K]] ? never : K;
}['identity' | 'access'];
type IFactAdapters<
  FROM extends IFactRecord,
  TO extends IFactRecord,
  REFUSAL = never,
> = {
  [K in keyof IFactRecord]?: (
    record: IHistoricalFields<FROM[K]>,
  ) => (object & IHistoricalFields<TO[K]>) | REFUSAL;
} & Record<IRequiredFactAdapters<FROM, TO>, unknown>;
type ISynchronousAdapters<CHANGES> = {
  [D in keyof CHANGES as D extends 'up' | 'down' ? D : never]: {
    [K in keyof CHANGES[D]]: CHANGES[D][K] extends (
      ...args: never[]
    ) => infer OUTPUT
      ? Extract<
          OUTPUT,
          PromiseLike<unknown> | Effect.Effect<unknown, unknown, unknown>
        > extends never
        ? unknown
        : never
      : unknown;
  };
};
type IRequiredDirections<FROM extends IFactRecord, TO extends IFactRecord> = ([
  IRequiredFactAdapters<FROM, TO>,
] extends [never]
  ? unknown
  : { up: unknown }) &
  ([IRequiredFactAdapters<TO, FROM>] extends [never]
    ? unknown
    : { down: unknown });
type IPreviousAuthorization<ACTOR extends IActor> = ReturnType<
  NonNullable<ACTOR['authorize']>
>;
type IAccessPolicyChanges<
  ACTOR extends IActor,
  CHANGES,
  ACCESS,
> = ACTOR extends { authentication: unknown }
  ? IValidAuthorizationOutput<
      CHANGES extends { authorize: infer AUTHORIZE }
        ? AUTHORIZE
        : ACTOR['authorize'],
      ACCESS
    > &
      (ACTOR['accessSchema'] extends IAccessSchema
        ? IGuardAccessFields<IAccessFacts<ACCESS>> extends IGuardAccessFields<
            ACTOR['accessSchema']['Type']
          >
          ? unknown
          : keyof ACTOR['guards'] extends never
            ? unknown
            : { guards: Record<keyof ACTOR['guards'], unknown> }
        : unknown)
  : unknown;
type IHistoricalGrants<ACTOR extends IActor, CONTRACTS> = Omit<
  ACTOR['contracts'] & ACTOR['historicalContracts'],
  keyof IPatched<ACTOR['contracts'], CONTRACTS>
>;

// Default authorization and a Session without an initializer impose no
// requirements on a later Actor's identity or claims.
type IRequiredPolicyChanges<
  ACTOR extends IActor,
  IDENTITY extends IIdentityShape,
  CLAIMS extends IClaimsSchema,
> = [IDENTITY, CLAIMS['Type']] extends [
  ILogin<ACTOR>['identity'],
  NonNullable<ILogin<ACTOR>['claimsSchema']>['Type'],
]
  ? unknown
  : ('authorize' extends ACTOR['__authoredPolicies']
      ? { authorize: unknown }
      : unknown) &
      ('initialize' extends ACTOR['__authoredPolicies']
        ? { session: null | { initialize: unknown } }
        : unknown) &
      (keyof ACTOR['guards'] extends never
        ? unknown
        : { guards: Record<keyof ACTOR['guards'], unknown> });

type IActorUpgradeChanges<
  ACTOR extends IActor,
  VERSION extends number,
  MODELS extends IPatch<IAnyModels>,
  DB extends IAnyQueryDbVersion,
  SELECTIONS extends IPatch<IQuerySelections>,
  CONTRACTS extends IPatch<IActorContracts<ACTOR['kind']>>,
  GUARDS extends Readonly<Record<string, unknown>>,
  CREDENTIALS extends Schema.Codec<unknown, unknown>,
  IDENTITY extends IIdentityShape,
  EXTRA extends IClaimsSchema,
  ACCESS extends IAccessSchema | undefined,
  CHANGES extends object,
  OWNED extends IAnyModels,
  CLAIMS extends IClaimsSchema,
> = { [K in keyof CHANGES]: CHANGES[K] } & Record<
  Exclude<keyof CHANGES, keyof typeof ActorChangesSchema.fields | 'from'>,
  never
> & {
    from: ACTOR;
    version?: VERSION;
    subscribable?: ACTOR extends {
      exposedModels: IAnyModels;
      authentication?: never;
    }
      ? true
      : never;
    db?: DB;
    membership?: (keyof IUpgradeOwnerModels<ACTOR, DB, OWNED> & string) | null;
    selections?: SELECTIONS &
      IExistingRemovals<ACTOR['selections'], SELECTIONS>;
    contracts?: CONTRACTS &
      IExistingRemovals<ACTOR['contracts'], CONTRACTS> &
      IValidActorContracts<
        NoInfer<IPatched<{}, CONTRACTS>>,
        IUpgradeOwnerModels<ACTOR, DB, OWNED>
      >;
    up?: IFactAdapters<
      IPreviousFacts<ACTOR>,
      IHistoricalFacts<NoInfer<IDENTITY>, NoInfer<CLAIMS>, NoInfer<ACCESS>>
    >;
    down?: IFactAdapters<
      IHistoricalFacts<NoInfer<IDENTITY>, NoInfer<CLAIMS>, NoInfer<ACCESS>>,
      IPreviousFacts<ACTOR>,
      typeof DownAdapterRefused
    >;
    authentication?: IAuthentication<
      IAddress<ACTOR['kind']>,
      CREDENTIALS,
      EXTRA,
      IDENTITY
    >;
    accessSchema?: ACCESS;
    exposedModels?: MODELS & IExistingRemovals<IExposed<ACTOR>, MODELS>;
    session?: null | {
      initialize?: IInitialization<
        ACTOR['kind'],
        IUpgradeOwnerModels<ACTOR, DB, OWNED>,
        IDENTITY,
        CLAIMS['Type']
      >;
    };
    guards?: GUARDS &
      Record<
        Exclude<
          keyof GUARDS,
          | keyof ACTOR['guards']
          | keyof IPatched<ACTOR['contracts'], CONTRACTS>
          | keyof IHistoricalGrants<ACTOR, CONTRACTS>
        >,
        never
      > &
      IKeyedChanges<
        IOwnerGuards<
          IPatched<ACTOR['contracts'], CONTRACTS> &
            IHistoricalGrants<ACTOR, CONTRACTS>,
          IUpgradeOwnerModels<ACTOR, DB, OWNED>,
          CLAIMS['Type'],
          ACTOR['kind'],
          IDENTITY,
          IAccessFacts<NoInfer<ACCESS>>
        >
      >;
  } & (ACTOR extends { authentication: unknown }
    ? NoInfer<
        IRequiredDirections<
          IPreviousFacts<ACTOR>,
          IHistoricalFacts<IDENTITY, CLAIMS, ACCESS>
        >
      >
    : {
        up?: never;
        down?: never;
        authentication?: never;
        accessSchema?: never;
        authorize?: never;
        aggregateApis?: never;
        session?: never;
        membership?: never;
        contracts?: never;
        guards?: never;
      }) &
  NoInfer<ISynchronousAdapters<CHANGES>> &
  NoInfer<IRequiredPolicyChanges<ACTOR, IDENTITY, CLAIMS>> &
  NoInfer<IAccessPolicyChanges<ACTOR, CHANGES, ACCESS>> &
  (IPatched<ACTOR['selections'], SELECTIONS> extends IValidQuerySelections<
    DB['models'],
    IPatched<ACTOR['selections'], SELECTIONS>
  >
    ? unknown
    : { selections: never });

type IUpgradedActor<
  ACTOR extends IActor,
  VERSION extends number,
  MODELS extends IPatch<IAnyModels>,
  DB extends IAnyQueryDbVersion,
  SELECTIONS extends IPatch<IQuerySelections>,
  CONTRACTS extends IPatch<IActorContracts<ACTOR['kind']>>,
  GUARDS extends Readonly<Record<string, unknown>>,
  CREDENTIALS extends Schema.Codec<unknown, unknown>,
  IDENTITY extends IIdentityShape,
  EXTRA extends IClaimsSchema,
  ACCESS extends IAccessSchema | undefined,
  CHANGES extends object,
  OWNED extends IAnyModels,
  CLAIMS extends IClaimsSchema,
  R,
  DEPENDENCIES extends IAggregateApiDependencies,
> = IActorRelease<
  ACTOR['kind'],
  ACTOR['name'],
  VERSION,
  DB,
  CHANGES extends { session: null }
    ? undefined
    : ACTOR extends { exposedModels: IAnyModels }
      ? IPatched<IExposed<ACTOR>, MODELS>
      : CHANGES extends { session: object }
        ? IPatched<{}, MODELS>
        : undefined,
  IPatched<ACTOR['selections'], SELECTIONS>,
  IPatched<ACTOR['contracts'], CONTRACTS>,
  IHistoricalGrants<ACTOR, CONTRACTS>,
  IPatched<ACTOR['guards'], GUARDS>,
  ACTOR extends { authentication: unknown }
    ? [CREDENTIALS] extends [never]
      ? ILogin<ACTOR>['credentialsSchema']
      : CREDENTIALS
    : never,
  IDENTITY,
  CLAIMS,
  ACCESS,
  R,
  CHANGES extends { authorize: unknown }
    ? DEPENDENCIES
    : NonNullable<ACTOR['aggregateApis']>,
  | Exclude<
      NonNullable<ACTOR['__authoredPolicies']>,
      CHANGES extends { session: null } ? 'initialize' : never
    >
  | (CHANGES extends { authorize: unknown } ? 'authorize' : never)
  | (CHANGES extends { session: { initialize: unknown } }
      ? 'initialize'
      : never),
  CHANGES extends { subscribable: true } ? true : ACTOR['subscribable'],
  CHANGES extends { ownedModels: IAnyModels }
    ? OWNED
    : NonNullable<ACTOR['ownedModels']>
>;

export function upgradeActor<
  const ACTOR extends IActor,
  const VERSION extends number = Sum<ACTOR['version'], 1>,
  const MODELS extends IPatch<IAnyModels> = {},
  const DB extends IAnyQueryDbVersion = IUpdatedDb<ACTOR, MODELS>,
  const SELECTIONS extends IPatch<IQuerySelections> = {},
  const CONTRACTS extends IPatch<IActorContracts<ACTOR['kind']>> = {},
  const GUARDS extends Readonly<Record<string, unknown>> = {},
  const CREDENTIALS extends Schema.Codec<unknown, unknown> = never,
  const IDENTITY extends IIdentityShape = ILogin<ACTOR>['identity'],
  const EXTRA extends IClaimsSchema = Schema.Struct<{}>,
  const ACCESS extends IAccessSchema | undefined = ACTOR extends {
    accessSchema: infer PREVIOUS extends IAccessSchema;
  }
    ? PREVIOUS
    : undefined,
  const CHANGES extends object = {},
  const OWNED extends IAnyModels = {},
  const OPERATIONS extends ILocalOperations = {},
  const SCHEDULES extends IActorContracts<ACTOR['kind']> = ACTOR extends {
    scheduledContracts?: infer C extends IActorContracts<ACTOR['kind']>;
  }
    ? C
    : {},
  CLAIMS extends IClaimsSchema = [CREDENTIALS] extends [never]
    ? NonNullable<ILogin<ACTOR>['claimsSchema']>
    : EXTRA,
>(
  props: IActorUpgradeChanges<
    ACTOR,
    VERSION,
    MODELS,
    DB,
    SELECTIONS,
    CONTRACTS,
    GUARDS,
    CREDENTIALS,
    IDENTITY,
    EXTRA,
    ACCESS,
    CHANGES,
    OWNED,
    CLAIMS
  > &
    IActorActivity<
      ACTOR['kind'],
      DB['models'],
      IDENTITY,
      NoInfer<ACCESS>,
      OWNED,
      OPERATIONS,
      SCHEDULES
    > & {
      authorize?: ILocalAuthorization<
        ACTOR['kind'],
        IUpgradeOwnerModels<ACTOR, DB, OWNED>,
        NoInfer<IDENTITY>,
        IAccessFacts<NoInfer<ACCESS>>
      >;
      aggregateApis?: never;
    } & (ACTOR extends { onEvaluatedCommand: unknown }
      ? unknown
      : { onEvaluatedCommand: unknown } & (ACTOR extends {
          authentication: unknown;
        }
          ? { authorize: unknown }
          : unknown)),
): NoInfer<
  IUpgradedActor<
    ACTOR,
    VERSION,
    MODELS,
    DB,
    SELECTIONS,
    CONTRACTS,
    GUARDS,
    CREDENTIALS,
    IDENTITY,
    EXTRA,
    ACCESS,
    CHANGES,
    OWNED,
    CLAIMS,
    never,
    {}
  > & {
    readonly scheduledContracts?: SCHEDULES;
    readonly onEvaluatedCommand: NonNullable<
      IAnyActorRelease<ACTOR['kind']>['onEvaluatedCommand']
    >;
  }
>;

export function upgradeActor<
  const ACTOR extends IActor,
  const VERSION extends number = Sum<ACTOR['version'], 1>,
  const MODELS extends IPatch<IAnyModels> = {},
  const DB extends IAnyQueryDbVersion = IUpdatedDb<ACTOR, MODELS>,
  const SELECTIONS extends IPatch<IQuerySelections> = {},
  const CONTRACTS extends IPatch<IActorContracts<ACTOR['kind']>> = {},
  const GUARDS extends Readonly<Record<string, unknown>> = {},
  const CREDENTIALS extends Schema.Codec<unknown, unknown> = never,
  const IDENTITY extends IIdentityShape = ILogin<ACTOR>['identity'],
  const EXTRA extends IClaimsSchema = Schema.Struct<{}>,
  const ACCESS extends IAccessSchema | undefined = ACTOR extends {
    accessSchema: infer PREVIOUS extends IAccessSchema;
  }
    ? PREVIOUS
    : undefined,
  R = Effect.Services<IPreviousAuthorization<ACTOR>>,
  const DEPENDENCIES extends IAggregateApiDependencies = {},
  const CHANGES extends object = {},
  CLAIMS extends IClaimsSchema = [CREDENTIALS] extends [never]
    ? NonNullable<ILogin<ACTOR>['claimsSchema']>
    : EXTRA,
>(
  props: IActorUpgradeChanges<
    ACTOR,
    VERSION,
    MODELS,
    DB,
    SELECTIONS,
    CONTRACTS,
    GUARDS,
    CREDENTIALS,
    IDENTITY,
    EXTRA,
    ACCESS,
    CHANGES,
    {},
    CLAIMS
  > & {
    onEvaluatedCommand?: never;
    ownedModels?: never;
    operations?: never;
    authorize?: IAuthorization<
      ACTOR['kind'],
      IUpgradeOwnerModels<ACTOR, DB, {}>,
      NoInfer<IDENTITY>,
      CLAIMS['Type'],
      IAccessFacts<NoInfer<ACCESS>>,
      R,
      DEPENDENCIES
    >;
    aggregateApis?: DEPENDENCIES;
  } & (ACTOR extends { onEvaluatedCommand: unknown } ? never : unknown),
): NoInfer<
  IUpgradedActor<
    ACTOR,
    VERSION,
    MODELS,
    DB,
    SELECTIONS,
    CONTRACTS,
    GUARDS,
    CREDENTIALS,
    IDENTITY,
    EXTRA,
    ACCESS,
    CHANGES,
    {},
    CLAIMS,
    R,
    DEPENDENCIES
  >
>;

export function upgradeActor(props: { from: IActor }): unknown {
  const { from, ...changes } = props;
  return applyActorChanges(from, changes);
}

const PatchSchema = Schema.Record(Schema.String, Schema.Unknown);
const ActorChangesSchema = Schema.Struct({
  version: Schema.optionalKey(Schema.Number),
  subscribable: Schema.optionalKey(Schema.Literal(true)),
  db: Schema.optionalKey(Schema.Unknown),
  membership: Schema.optionalKey(Schema.NullOr(Schema.NonEmptyString)),
  exposedModels: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.NullOr(Schema.declare(isModel))),
  ),
  session: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({ initialize: Schema.optionalKey(Schema.Unknown) }),
    ),
  ),
  up: Schema.optionalKey(ActorAdapters),
  down: Schema.optionalKey(ActorAdapters),
  authentication: Schema.optionalKey(Schema.Unknown),
  selections: Schema.optionalKey(PatchSchema),
  contracts: Schema.optionalKey(PatchSchema),
  accessSchema: Schema.optionalKey(Schema.Unknown),
  authorize: Schema.optionalKey(Schema.Unknown),
  scheduledContracts: Schema.optionalKey(Schema.Unknown),
  ownedModels: Schema.optionalKey(Schema.Unknown),
  operations: Schema.optionalKey(Schema.Unknown),
  onEvaluatedCommand: Schema.optionalKey(Schema.Unknown),
  aggregateApis: Schema.optionalKey(Schema.Unknown),
  guards: Schema.optionalKey(PatchSchema),
});

export function applyActorChanges(from: IActor, changes: unknown): unknown {
  const actor = Schema.decodeUnknownSync(
    Schema.Union([AggregateActorReleaseSchema, ServiceActorReleaseSchema]),
  )(from);
  const {
    version = actor.version + 1,
    exposedModels,
    session,
    membership = actor.membership,
    selections,
    contracts,
    guards,
    up,
    down,
    ...fields
  } = Schema.decodeUnknownSync(ActorChangesSchema, {
    onExcessProperty: 'error',
  })(changes);
  if (
    !actor.authentication &&
    (up || down || session !== undefined || 'authentication' in fields)
  ) {
    throw new Error(
      'Only an authenticated Actor can update its identity or Session',
    );
  }
  if (session === null && exposedModels) {
    throw new Error('Cannot change exposed models while removing a Session');
  }
  if (
    actor.authentication &&
    !actor.onEvaluatedCommand &&
    fields.onEvaluatedCommand &&
    !('authorize' in fields)
  ) {
    throw new Error(
      'Declare a local authorization policy with the Actor evaluated command hook',
    );
  }
  if ('aggregateApis' in fields && !('authorize' in fields)) {
    throw new Error(
      'Declare the authorization policy with its pinned Aggregate APIs',
    );
  }
  let db = actor.db;
  if (exposedModels && !('db' in fields)) {
    const queryModels = { ...actor.db.models };
    mapValues(exposedModels, (model, name) => {
      if (model !== null && model.version !== queryModels[name]?.version) {
        queryModels[name] = model;
      }
    });
    db = makeQueryDbVersion({ models: queryModels });
  }
  const nextSession =
    session === null
      ? undefined
      : session === undefined
        ? actor.session
        : { ...actor.session, ...session };
  const updated = {
    version,
    db,
    ...(actor.subscribable ? { subscribable: true } : {}),
    ...(membership ? { membership } : {}),
    ...(actor.authentication
      ? { authentication: actor.authentication, authorize: actor.authorize }
      : {}),
    ...(actor.aggregateApis && !('authorize' in fields)
      ? { aggregateApis: actor.aggregateApis }
      : {}),
    ...(actor.accessSchema ? { accessSchema: actor.accessSchema } : {}),
    ...(session !== null &&
    (actor.exposedModels || exposedModels || nextSession)
      ? { exposedModels: patchRecord(actor.exposedModels ?? {}, exposedModels) }
      : {}),
    ...(nextSession ? { session: nextSession } : {}),
    ...(actor.ownerWide ? { ownerWide: actor.ownerWide } : {}),
    ...(actor.scheduledContracts
      ? { scheduledContracts: actor.scheduledContracts }
      : {}),
    ...(actor.ownedModels ? { ownedModels: actor.ownedModels } : {}),
    ...(actor.operations ? { operations: actor.operations } : {}),
    ...(actor.onEvaluatedCommand
      ? { onEvaluatedCommand: actor.onEvaluatedCommand }
      : {}),
    ...fields,
    selections: patchRecord<unknown>(actor.selections, selections),
    contracts: patchRecord<unknown>(actor.contracts, contracts),
    guards: patchRecord<unknown>(actor.guards, guards),
  };
  const next = Schema.is(AggregateActorReleaseSchema)(actor)
    ? constructAggregateActor(actor.name, updated, actor)
    : constructServiceActor(actor.name, updated, actor);
  assertInheritedGuardInputs(actor, next, actor.guards, next.guards);
  actorUpgrades.set(next, { previous: actor, up, down });
  return next;
}
