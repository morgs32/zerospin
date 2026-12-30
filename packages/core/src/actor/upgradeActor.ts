import type { IInferDecodedRow } from '@zerospin/shapes';
import type * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';
import type { Sum } from 'type-fest';

import type { IAnyAggregateActorRelease } from '../aggregateActor/types.ts';
import type { IAggregateApiDependencies } from '../contracts/aggregateApiDependencies.ts';
import {
  assertInheritedGuardInputs,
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

import { ActorAdapter, actorUpgrades } from './adaptActorFacts.ts';
import {
  AggregateActorReleaseSchema,
  constructAggregateActor,
  constructServiceActor,
  ServiceActorReleaseSchema,
} from './constructActor.ts';
import type { IValidActorContracts } from './makeActor.ts';
import type {
  IAccessFacts,
  IAccessSchema,
  IActorContracts,
  IActorRelease,
  IAddress,
  IAuthorization,
  IInitialization,
  IValidAuthorizationOutput,
} from './types.ts';
import type { IHistoricalFields } from './Unrecorded.ts';

type IActor = IAnyAggregateActorRelease | IAnyServiceActorRelease;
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
> = {
  identity: IHistoricalFields<IInferDecodedRow<IDENTITY>>;
  claims: IHistoricalFields<CLAIMS['Type']>;
};
type IPreviousFacts<ACTOR extends IActor> = IHistoricalFacts<
  ILogin<ACTOR>['identity'],
  NonNullable<ILogin<ACTOR>['claimsSchema']>
>;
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
        ? IAccessFacts<ACCESS> extends ACTOR['accessSchema']['Type']
          ? unknown
          : { guards: Record<keyof ACTOR['guards'], unknown> }
        : unknown)
  : unknown;
type IUpdatedGrants<ACTOR extends IActor, CONTRACTS, DEPRECATED> = Omit<
  IPatched<ACTOR['contracts'], CONTRACTS>,
  keyof IPatched<ACTOR['deprecated']['contracts'], DEPRECATED>
>;

// Default authorization and a Session without an initializer impose no
// requirements on a later Actor's identity or claims.
type IRequiredPolicyChanges<
  ACTOR extends IActor,
  IDENTITY extends IIdentityShape,
  CLAIMS extends IClaimsSchema,
> = ACTOR['name'] extends 'system'
  ? unknown
  : [IDENTITY, CLAIMS['Type']] extends [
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

export function upgradeActor<
  const ACTOR extends IActor,
  const VERSION extends number = Sum<ACTOR['version'], 1>,
  const MODELS extends IPatch<IAnyModels> = {},
  const DB extends IAnyQueryDbVersion = IUpdatedDb<ACTOR, MODELS>,
  const SELECTIONS extends IPatch<IQuerySelections> = {},
  const CONTRACTS extends IActorContracts<ACTOR['kind']> = {},
  const DEPRECATED extends IPatch<IActorContracts<ACTOR['kind']>> = {},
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
  props: { [K in keyof CHANGES]: CHANGES[K] } & {
    from: ACTOR;
    version?: VERSION;
    subscribable?: ACTOR extends {
      kind: 'aggregate';
      exposedModels: IAnyModels;
      authentication?: never;
    }
      ? true
      : never;
    db?: DB;
    selections?: SELECTIONS &
      IExistingRemovals<ACTOR['selections'], SELECTIONS>;
    contracts?: CONTRACTS &
      IValidActorContracts<NoInfer<CONTRACTS>, DB['models']>;
    deprecated?: {
      contracts: DEPRECATED &
        IExistingRemovals<ACTOR['deprecated']['contracts'], DEPRECATED> &
        IValidActorContracts<NoInfer<IPatched<{}, DEPRECATED>>, DB['models']>;
    };
    up?: ACTOR['name'] extends 'system'
      ? never
      : (
          facts: IPreviousFacts<ACTOR>,
        ) => IHistoricalFacts<NoInfer<IDENTITY>, NoInfer<CLAIMS>>;
    down?: ACTOR['name'] extends 'system'
      ? never
      : (
          facts: IHistoricalFacts<NoInfer<IDENTITY>, NoInfer<CLAIMS>>,
        ) => IPreviousFacts<ACTOR>;
    authentication?: ACTOR['name'] extends 'system'
      ? never
      : IAuthentication<IAddress<ACTOR['kind']>, CREDENTIALS, EXTRA, IDENTITY>;
    accessSchema?: ACTOR['name'] extends 'system' ? never : ACCESS;
    authorize?: ACTOR['name'] extends 'system'
      ? never
      : IAuthorization<
          ACTOR['kind'],
          DB['models'],
          IDENTITY,
          CLAIMS['Type'],
          IAccessFacts<NoInfer<ACCESS>>,
          R,
          DEPENDENCIES
        >;
    aggregateApis?: ACTOR['name'] extends 'system' ? never : DEPENDENCIES;
    exposedModels?: ACTOR['name'] extends 'system'
      ? never
      : MODELS & IExistingRemovals<IExposed<ACTOR>, MODELS>;
    session?: ACTOR['name'] extends 'system'
      ? never
      : null | {
          initialize?: IInitialization<
            ACTOR['kind'],
            DB['models'],
            IDENTITY,
            CLAIMS['Type']
          >;
        };
    guards?: GUARDS &
      Record<
        Exclude<
          keyof GUARDS,
          | keyof ACTOR['guards']
          | keyof IUpdatedGrants<ACTOR, CONTRACTS, DEPRECATED>
          | keyof IPatched<ACTOR['deprecated']['contracts'], DEPRECATED>
        >,
        never
      > &
      IKeyedChanges<
        IOwnerGuards<
          IUpdatedGrants<ACTOR, CONTRACTS, DEPRECATED> &
            IPatched<ACTOR['deprecated']['contracts'], DEPRECATED>,
          DB['models'],
          CLAIMS['Type'],
          ACTOR['kind'],
          ACTOR['name'],
          IDENTITY,
          IAccessFacts<NoInfer<ACCESS>>
        >
      >;
  } & (ACTOR extends { authentication: unknown } | { name: 'system' }
      ? unknown
      : {
          up?: never;
          down?: never;
          authentication?: never;
          accessSchema?: never;
          authorize?: never;
          aggregateApis?: never;
          session?: never;
          contracts?: never;
          deprecated?: never;
          guards?: never;
        }) &
    NoInfer<IRequiredPolicyChanges<ACTOR, IDENTITY, CLAIMS>> &
    NoInfer<IAccessPolicyChanges<ACTOR, CHANGES, ACCESS>> &
    (IPatched<ACTOR['selections'], SELECTIONS> extends IValidQuerySelections<
      DB['models'],
      IPatched<ACTOR['selections'], SELECTIONS>
    >
      ? unknown
      : { selections: never }),
): IActorRelease<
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
  IUpdatedGrants<ACTOR, CONTRACTS, DEPRECATED>,
  IPatched<ACTOR['deprecated']['contracts'], DEPRECATED>,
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
  CHANGES extends { subscribable: true } ? true : ACTOR['subscribable']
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
  exposedModels: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.NullOr(Schema.declare(isModel))),
  ),
  session: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({ initialize: Schema.optionalKey(Schema.Unknown) }),
    ),
  ),
  up: Schema.optionalKey(ActorAdapter),
  down: Schema.optionalKey(ActorAdapter),
  authentication: Schema.optionalKey(Schema.Unknown),
  selections: Schema.optionalKey(PatchSchema),
  contracts: Schema.optionalKey(PatchSchema),
  deprecated: Schema.optionalKey(Schema.Struct({ contracts: PatchSchema })),
  accessSchema: Schema.optionalKey(Schema.Unknown),
  authorize: Schema.optionalKey(Schema.Unknown),
  aggregateApis: Schema.optionalKey(Schema.Unknown),
  guards: Schema.optionalKey(PatchSchema),
});

// A release can adopt multiple Actor upgrades at once. Only the upgrades
// from its own predecessor prove that a missing grant passed through deprecation.
export function assertActorGrantTransition(
  from: IActor,
  next: IActor | undefined,
) {
  for (let actor = next; actor; actor = actorUpgrades.get(actor)?.previous) {
    if (actor === from) return;
  }
  const retained = (name: string) =>
    next &&
    (Object.hasOwn(next.contracts, name) ||
      Object.hasOwn(next.deprecated.contracts, name));
  mapValues(from.contracts, (_, name) => {
    if (!retained(name)) {
      throw new Error(
        `Deprecate ${from.name}.${name} before removing its grant`,
      );
    }
  });
  // Removing the Actor explicitly also removes all of its replay-only grants.
  if (!next) return;
  mapValues(from.deprecated.contracts, (_, name) => {
    if (!retained(name)) {
      throw new Error(
        `Explicitly remove deprecated grant ${from.name}.${name}`,
      );
    }
  });
}

export function applyActorChanges(from: IActor, changes: unknown): unknown {
  const actor = Schema.decodeUnknownSync(
    Schema.Union([AggregateActorReleaseSchema, ServiceActorReleaseSchema]),
  )(from);
  const {
    version = actor.version + 1,
    exposedModels,
    session,
    selections,
    contracts,
    deprecated,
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
  mapValues(contracts ?? {}, (contract, name) => {
    if (contract === null) {
      throw new Error(
        `Deprecate ${actor.name}.${name} before removing its grant`,
      );
    }
  });
  const active = patchRecord<unknown>(actor.contracts, contracts);
  const withdrawn = patchRecord<unknown>(
    actor.deprecated.contracts,
    deprecated?.contracts,
  );
  mapValues(withdrawn, (_, name) => {
    if (!Object.hasOwn(contracts ?? {}, name)) delete active[name];
  });
  const updated = {
    version,
    db,
    ...(actor.subscribable ? { subscribable: true } : {}),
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
    ...fields,
    selections: patchRecord<unknown>(actor.selections, selections),
    contracts: active,
    deprecated: { contracts: withdrawn },
    guards: patchRecord<unknown>(actor.guards, guards),
  };
  const next = Schema.is(AggregateActorReleaseSchema)(actor)
    ? constructAggregateActor(actor.name, updated, actor)
    : constructServiceActor(actor.name, updated, actor);
  assertInheritedGuardInputs(actor, next, actor.guards, next.guards);
  actorUpgrades.set(next, { previous: actor, up, down });
  return next;
}
