import type * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';
import type { Sum } from 'type-fest';

import {
  AggregateActorReleaseSchema,
  constructAggregateActorRelease,
  type IAggregateActorRelease,
  type IAuthorizationClaims,
  type IValidActorContracts,
} from '../aggregateActor/make/constructAggregateActorRelease/constructAggregateActorRelease.ts';
import type {
  IAggregateActorAuthorization,
  IAggregateActorInitialization,
  IAggregateActorSessionAccess,
  IAnyAggregateActorRelease,
} from '../aggregateActor/types.ts';
import type { IAggregateApiDependencies } from '../contracts/aggregateApiDependencies.ts';
import {
  assertInheritedGuardInputs,
  type IOwnerGuards,
} from '../contracts/ownerGuards.ts';
import type {
  IAggregateContracts,
  IServiceContracts,
} from '../contracts/types.ts';
import {
  patchRecord,
  type IExistingRemovals,
  type IKeyedChanges,
  type IPatch,
  type IPatched,
} from '../declaration/patchRecord.ts';
import { assertInheritedActorClaims } from '../identity/actorClaimsSchema.ts';
import type { IIdentityShape } from '../identity/makeIdentity.ts';
import type {
  IAggregateAuthentication,
  IClaimsSchema,
  IServiceActorClaimsSchema,
  IServiceAuthentication,
  IUpdatedActorClaims,
} from '../identity/types.ts';
import { isModel } from '../models/make/makeModel.ts';
import {
  makeQueryDbVersion,
  type IAnyQueryDbVersion,
  type IQueryDbVersion,
  type IQuerySelections,
  type IValidQuerySelections,
} from '../models/make/makeQueryDbVersion.ts';
import type { IAnyModels } from '../models/types.ts';
import {
  constructServiceActorRelease,
  ServiceActorReleaseSchema,
  type IServiceActorRelease,
} from '../serviceActor/make/constructServiceActorRelease.ts';
import type {
  IAnyServiceActorRelease,
  IServiceActorAuthorization,
} from '../serviceActor/types.ts';

type IUpdatedIdentity<
  PREVIOUS extends IAnyAggregateActorRelease,
  CREDENTIALS,
  IDENTITY,
> = [CREDENTIALS] extends [never]
  ? Required<PREVIOUS['authentication']>['identity']
  : IDENTITY;

type IActor = IAnyAggregateActorRelease | IAnyServiceActorRelease;
type IUpdatedDb<
  A extends IActor,
  M extends IPatch<IAnyModels>,
> = keyof M extends never
  ? A['db']
  : IQueryDbVersion<
      IPatched<
        A['db']['models'],
        { [K in keyof M as M[K] extends null ? never : K]: M[K] }
      >
    >;
type ISame<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type IAuthorizeRequirements<
  AUTHORIZE extends IAnyAggregateActorRelease['authorize'],
> = Effect.Services<ReturnType<AUTHORIZE>>;
/** Inherit omitted fields and replace supplied map entries by key. */
export function upgradeActor<
  const PREVIOUS extends IAnyAggregateActorRelease,
  const VERSION extends number = Sum<PREVIOUS['version'], 1>,
  const MODELS extends IPatch<IAnyModels> = {},
  const DB extends IAnyQueryDbVersion = IUpdatedDb<PREVIOUS, MODELS>,
  const EXTRA extends IClaimsSchema = Schema.Struct<{}>,
  const SELECTIONS extends IPatch<IQuerySelections> = {},
  const CONTRACTS extends IPatch<IAggregateContracts> = {},
  const AUTHORIZE extends IAnyAggregateActorRelease['authorize'] =
    PREVIOUS['authorize'],
  AUTHORIZE_REQUIREMENTS = never,
  const CREDENTIALS extends Schema.Codec<unknown, unknown> = never,
  const DEPENDENCIES extends IAggregateApiDependencies = {},
  const IDENTITY extends IIdentityShape | undefined = undefined,
  const CHANGES extends object = {},
>(
  props: CHANGES & {
    from: PREVIOUS;
    version?: VERSION;
    authentication?: IAggregateAuthentication<CREDENTIALS, EXTRA, IDENTITY>;
    initialize?: IAggregateActorInitialization<
      IUpdatedActorClaims<PREVIOUS, CREDENTIALS, EXTRA>['Type'],
      DB['models'],
      IUpdatedIdentity<PREVIOUS, CREDENTIALS, IDENTITY>
    >;
    db?: DB;
    models?: MODELS & IExistingRemovals<PREVIOUS['exposedModels'], MODELS>;
    selections?: SELECTIONS &
      IExistingRemovals<PREVIOUS['selections'], SELECTIONS>;
    contracts?: CONTRACTS & IExistingRemovals<PREVIOUS['contracts'], CONTRACTS>;
    sessionAccess?: IAggregateActorSessionAccess<DB['models'], DEPENDENCIES>;
    authorize?: AUTHORIZE &
      IAggregateActorAuthorization<
        IAuthorizationClaims<
          IUpdatedActorClaims<PREVIOUS, CREDENTIALS, EXTRA>,
          IUpdatedIdentity<PREVIOUS, CREDENTIALS, IDENTITY>
        >,
        AUTHORIZE_REQUIREMENTS,
        DB['models'],
        IUpdatedIdentity<PREVIOUS, CREDENTIALS, IDENTITY>
      >;
  } & (ISame<AUTHORIZE, PREVIOUS['authorize']> extends true
      ? unknown
      : { authorize: AUTHORIZE }) &
    (IPatched<PREVIOUS['selections'], SELECTIONS> extends IValidQuerySelections<
      DB['models'],
      IPatched<PREVIOUS['selections'], SELECTIONS>
    >
      ? unknown
      : { selections: never }) &
    (IPatched<PREVIOUS['contracts'], CONTRACTS> extends IValidActorContracts<
      IPatched<PREVIOUS['contracts'], CONTRACTS>,
      IPatched<PREVIOUS['exposedModels'], MODELS>,
      IAuthorizationClaims<
        IUpdatedActorClaims<PREVIOUS, CREDENTIALS, EXTRA>,
        IUpdatedIdentity<PREVIOUS, CREDENTIALS, IDENTITY>
      >
    >
      ? unknown
      : { contracts: never }),
): IAggregateActorRelease<
  PREVIOUS['name'],
  VERSION,
  DB,
  IPatched<PREVIOUS['exposedModels'], MODELS>,
  IUpdatedActorClaims<PREVIOUS, CREDENTIALS, EXTRA>,
  IPatched<PREVIOUS['selections'], SELECTIONS>,
  IPatched<PREVIOUS['contracts'], CONTRACTS>,
  IAuthorizeRequirements<AUTHORIZE>,
  [CREDENTIALS] extends [never]
    ? PREVIOUS['authentication']['credentialsSchema']
    : CREDENTIALS,
  'sessionAccess' extends keyof CHANGES
    ? DEPENDENCIES
    : NonNullable<NonNullable<PREVIOUS['sessionAccess']>['aggregateApis']>,
  IUpdatedIdentity<PREVIOUS, CREDENTIALS, IDENTITY>,
  AUTHORIZE
>;
export function upgradeActor<
  const PREVIOUS extends IAnyServiceActorRelease,
  const VERSION extends number = Sum<PREVIOUS['version'], 1>,
  const MODELS extends IPatch<IAnyModels> = {},
  const DB extends IAnyQueryDbVersion = IUpdatedDb<PREVIOUS, MODELS>,
  const EXTRA extends IClaimsSchema = Schema.Struct<{}>,
  const SELECTIONS extends IPatch<IQuerySelections> = {},
  const CONTRACTS extends IPatch<IServiceContracts> = {},
  AUTHORIZE_REQUIREMENTS = Effect.Services<
    ReturnType<NonNullable<PREVIOUS['authorize']>>
  >,
  const CREDENTIALS extends Schema.Codec<unknown, unknown> = never,
  const GUARDS extends Readonly<Record<string, unknown>> = {},
>(
  props: {
    from: PREVIOUS;
    version?: VERSION;
    authentication?: IServiceAuthentication<CREDENTIALS, EXTRA>;
    db?: DB;
    models?: MODELS & IExistingRemovals<PREVIOUS['exposedModels'], MODELS>;
    selections?: SELECTIONS &
      IExistingRemovals<PREVIOUS['selections'], SELECTIONS>;
    contracts?: CONTRACTS & IExistingRemovals<PREVIOUS['contracts'], CONTRACTS>;
    authorize?: IServiceActorAuthorization<
      IServiceActorClaimsSchema<
        IUpdatedActorClaims<PREVIOUS, CREDENTIALS, EXTRA>
      >['Type'],
      AUTHORIZE_REQUIREMENTS,
      DB['models']
    >;
    guards?: GUARDS &
      Record<
        Exclude<
          keyof GUARDS,
          | keyof PREVIOUS['guards']
          | keyof IPatched<PREVIOUS['contracts'], CONTRACTS>
        >,
        never
      > &
      IKeyedChanges<
        IOwnerGuards<
          IPatched<PREVIOUS['contracts'], CONTRACTS>,
          DB['models'],
          IServiceActorClaimsSchema<
            IUpdatedActorClaims<PREVIOUS, CREDENTIALS, EXTRA>
          >['Type'],
          'actor',
          unknown
        >
      > & {
        [K in Exclude<
          keyof PREVIOUS['guards'],
          keyof IPatched<PREVIOUS['contracts'], CONTRACTS>
        >]?: null;
      };
  } & (IPatched<
    PREVIOUS['selections'],
    SELECTIONS
  > extends IValidQuerySelections<
    DB['models'],
    IPatched<PREVIOUS['selections'], SELECTIONS>
  >
    ? unknown
    : { selections: never }) &
    (IPatched<PREVIOUS['contracts'], CONTRACTS> extends IValidActorContracts<
      IPatched<PREVIOUS['contracts'], CONTRACTS>,
      IPatched<PREVIOUS['exposedModels'], MODELS>,
      IServiceActorClaimsSchema<
        IUpdatedActorClaims<PREVIOUS, CREDENTIALS, EXTRA>
      >['Type']
    >
      ? unknown
      : { contracts: never }),
): IServiceActorRelease<
  PREVIOUS['name'],
  VERSION,
  DB,
  IPatched<PREVIOUS['exposedModels'], MODELS>,
  IUpdatedActorClaims<PREVIOUS, CREDENTIALS, EXTRA>,
  IPatched<PREVIOUS['selections'], SELECTIONS>,
  IPatched<PREVIOUS['contracts'], CONTRACTS>,
  AUTHORIZE_REQUIREMENTS,
  [CREDENTIALS] extends [never]
    ? PREVIOUS['authentication']['credentialsSchema']
    : CREDENTIALS,
  IPatched<PREVIOUS['guards'], GUARDS>
>;
export function upgradeActor({ from, ...changes }: { from: IActor }): unknown {
  return applyActorChanges(from, changes);
}

const PatchSchema = Schema.Record(Schema.String, Schema.Unknown);
const ActorChangesSchema = Schema.Struct({
  version: Schema.optionalKey(Schema.Number),
  db: Schema.optionalKey(Schema.Unknown),
  models: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.NullOr(Schema.declare(isModel))),
  ),
  authentication: Schema.optionalKey(Schema.Unknown),
  selections: Schema.optionalKey(PatchSchema),
  contracts: Schema.optionalKey(PatchSchema),
  authorize: Schema.optionalKey(Schema.Unknown),
  sessionAccess: Schema.optionalKey(Schema.Unknown),
  initialize: Schema.optionalKey(Schema.Unknown),
  guards: Schema.optionalKey(PatchSchema),
});

/** A release can finish an Actor's selections without changing its version. */
export function applyActorChanges(from: IActor, changes: unknown): unknown {
  const actor = Schema.decodeUnknownSync(
    Schema.Union([AggregateActorReleaseSchema, ServiceActorReleaseSchema]),
  )(from);
  const {
    version = actor.version + 1,
    models,
    selections,
    contracts,
    guards,
    ...fields
  } = Schema.decodeUnknownSync(ActorChangesSchema, {
    onExcessProperty: 'error',
  })(changes);
  let db = actor.db;
  if (models && !('db' in fields)) {
    // Withdrawal removes exposure only. Private reads may still use the model.
    const queryModels = { ...actor.db.models };
    mapValues(models, (model, name) => {
      if (model !== null) queryModels[name] = model;
    });
    db = makeQueryDbVersion({ models: queryModels });
  }
  const props = {
    version,
    db,
    models: patchRecord(actor.exposedModels, models),
    authentication: actor.authentication,
    ...(actor.authorize === undefined ? {} : { authorize: actor.authorize }),
    ...fields,
    selections: patchRecord<unknown>(actor.selections, selections),
    contracts: patchRecord<unknown>(actor.contracts, contracts),
  };
  if (actor.kind === 'aggregate') {
    if (guards !== undefined) {
      throw new Error('Aggregate guards belong on the release');
    }
    return constructAggregateActorRelease(
      { name: actor.name },
      {
        ...(actor.sessionAccess ? { sessionAccess: actor.sessionAccess } : {}),
        ...(actor.initialize ? { initialize: actor.initialize } : {}),
        ...props,
      },
      actor,
    );
  }
  const next = constructServiceActorRelease(
    { name: actor.name },
    {
      ...props,
      guards: patchRecord<unknown>(actor.guards, guards),
    },
    actor,
  );
  assertInheritedGuardInputs(actor, next, actor.guards, next.guards);
  if (
    actor.authentication.claimsSchema !== next.authentication.claimsSchema &&
    actor.authorize !== undefined &&
    actor.authorize === next.authorize
  ) {
    assertInheritedActorClaims(actor.claimsSchema, next.claimsSchema);
  }
  return next;
}
