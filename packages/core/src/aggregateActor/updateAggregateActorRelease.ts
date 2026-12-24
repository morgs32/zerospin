import type * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IAggregateApiDependencies } from '../contracts/aggregateApiDependencies.ts';
import type { IAggregateContracts } from '../contracts/types.ts';
import type { IIdentityShape } from '../identity/makeIdentity.ts';
import type {
  IAggregateAuthentication,
  IClaimsSchema,
  IUpdatedActorClaims,
} from '../identity/types.ts';
import type {
  IAnyQueryDbVersion,
  IQuerySelections,
  IValidQuerySelections,
} from '../models/make/makeQueryDbVersion.ts';
import type { IAnyModels } from '../models/types.ts';

import {
  AggregateActorReleaseSchema,
  constructAggregateActorRelease,
  type IAggregateActorRelease,
  type IAuthorizationClaims,
  type IValidActorContracts,
} from './make/makeAggregateActorRelease/makeAggregateActorRelease.ts';
import type {
  IAggregateActorAuthorization,
  IAggregateActorInitialization,
  IAggregateActorSessionAccess,
  IAnyAggregateActorRelease,
} from './types.ts';

type IUpdatedIdentity<
  PREVIOUS extends IAnyAggregateActorRelease,
  CREDENTIALS,
  IDENTITY,
> = [CREDENTIALS] extends [never]
  ? Required<PREVIOUS['authentication']>['identity']
  : IDENTITY;
type IMerge<A, B> = Omit<A, keyof B> & B;
type ISame<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type IAuthorizeRequirements<
  AUTHORIZE extends IAnyAggregateActorRelease['authorize'],
> = Effect.Services<ReturnType<AUTHORIZE>>;
const ChangesSchema = Schema.Struct({
  version: Schema.Unknown,
  db: Schema.optionalKey(Schema.Unknown),
  exposedModels: Schema.optionalKey(Schema.Unknown),
  authentication: Schema.optionalKey(Schema.Unknown),
  selections: Schema.optionalKey(Schema.Unknown),
  contracts: Schema.optionalKey(Schema.Unknown),
  sessionAccess: Schema.optionalKey(Schema.Unknown),
  authorize: Schema.optionalKey(Schema.Unknown),
  initialize: Schema.optionalKey(Schema.Unknown),
});

function merge<A extends object, B extends object>(
  previous: A,
  changes?: B,
): IMerge<A, B> {
  return Object.assign({}, previous, changes);
}

/** Inherit omitted fields and replace supplied map entries by key. */
export function updateAggregateActorRelease<
  const PREVIOUS extends IAnyAggregateActorRelease,
  const VERSION extends number,
  const DB extends IAnyQueryDbVersion = PREVIOUS['db'],
  const MODELS extends IAnyModels = PREVIOUS['exposedModels'],
  const EXTRA extends IClaimsSchema = Schema.Struct<{}>,
  const SELECTIONS extends IQuerySelections = {},
  const CONTRACTS extends IAggregateContracts = {},
  const AUTHORIZE extends IAnyAggregateActorRelease['authorize'] =
    PREVIOUS['authorize'],
  AUTHORIZE_REQUIREMENTS = never,
  const CREDENTIALS extends Schema.Codec<unknown, unknown> = never,
  const DEPENDENCIES extends IAggregateApiDependencies = {},
  const IDENTITY extends IIdentityShape | undefined = undefined,
  const CHANGES extends object = {},
>(
  previous: PREVIOUS,
  changes: CHANGES & {
    version: VERSION;
    authentication?: IAggregateAuthentication<CREDENTIALS, EXTRA, IDENTITY>;
    initialize?: IAggregateActorInitialization<
      IUpdatedActorClaims<PREVIOUS, CREDENTIALS, EXTRA>['Type'],
      DB['models'],
      IUpdatedIdentity<PREVIOUS, CREDENTIALS, IDENTITY>
    >;
    db?: DB;
    exposedModels?: MODELS;
    selections?: SELECTIONS & IValidQuerySelections<DB['models'], SELECTIONS>;
    contracts?: CONTRACTS;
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
  } & (ISame<DB, PREVIOUS['db']> extends true ? unknown : { db: DB }) &
    (ISame<MODELS, PREVIOUS['exposedModels']> extends true
      ? unknown
      : { exposedModels: MODELS }) &
    (ISame<AUTHORIZE, PREVIOUS['authorize']> extends true
      ? unknown
      : { authorize: AUTHORIZE }) &
    (IMerge<PREVIOUS['selections'], SELECTIONS> extends IValidQuerySelections<
      DB['models'],
      IMerge<PREVIOUS['selections'], SELECTIONS>
    >
      ? unknown
      : { selections: never }) &
    (IMerge<PREVIOUS['contracts'], CONTRACTS> extends IValidActorContracts<
      IMerge<PREVIOUS['contracts'], CONTRACTS>,
      MODELS,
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
  MODELS,
  IUpdatedActorClaims<PREVIOUS, CREDENTIALS, EXTRA>,
  IMerge<PREVIOUS['selections'], SELECTIONS>,
  IMerge<PREVIOUS['contracts'], CONTRACTS>,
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
export function updateAggregateActorRelease(
  previous: unknown,
  changes: unknown,
): unknown {
  const actor = Schema.decodeUnknownSync(AggregateActorReleaseSchema)(previous);
  const overrides = Schema.decodeUnknownSync(ChangesSchema, {
    onExcessProperty: 'error',
  })(changes);
  const { selections, contracts, ...fields } = overrides;
  const mapSchema = Schema.Record(Schema.String, Schema.Unknown);
  return constructAggregateActorRelease(
    { name: actor.name },
    {
      db: actor.db,
      exposedModels: actor.exposedModels,
      authentication: actor.authentication,
      ...(actor.sessionAccess ? { sessionAccess: actor.sessionAccess } : {}),
      authorize: actor.authorize,
      ...(actor.initialize ? { initialize: actor.initialize } : {}),
      ...fields,
      selections: merge(
        actor.selections,
        selections === undefined
          ? undefined
          : Schema.decodeUnknownSync(mapSchema)(selections),
      ),
      contracts: merge(
        actor.contracts,
        contracts === undefined
          ? undefined
          : Schema.decodeUnknownSync(mapSchema)(contracts),
      ),
    },
    actor,
  );
}
