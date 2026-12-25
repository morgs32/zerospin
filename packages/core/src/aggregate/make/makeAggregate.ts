import type * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import { AggregateActorReleaseSchema } from '../../aggregateActor/make/constructAggregateActorRelease/constructAggregateActorRelease.ts';
import { assertSameCoreInstance } from '../../assertSameCoreInstance.ts';
import { isAggregateContract } from '../../contracts/make/constructContractRelease.ts';
import '@zerospin/server-only';

import {
  isAggregateContractExtension,
  type IAggregateContractExtension,
} from '../../contracts/makeAggregateContractExtension.ts';
import {
  assertInheritedGuardInputs,
  OwnerGuardsSchema,
  type IOwnerGuards,
} from '../../contracts/ownerGuards.ts';
import type {
  IAggregateContracts,
  IGrantedContracts,
  IUnscheduledGrants,
} from '../../contracts/types.ts';
import { assembleOwnerContracts } from '../../declaration/assembleOwnerContracts.ts';
import { AuthoredNameSchema } from '../../declaration/AuthoredNameSchema.ts';
import {
  patchRecord,
  type IExistingRemovals,
  type IKeyedChanges,
  type IPatch,
  type IPatched,
} from '../../declaration/patchRecord.ts';
import {
  ReleaseApiSchema,
  type IReleaseApi,
  type IReleaseApiDefinition,
} from '../../declaration/releaseApi.ts';
import {
  predecessor,
  upgradeRelease,
  type IActorChanges,
  type IAdoptedActors,
  type IPredecessor,
  type IReleaseContracts,
  type IReleaseModels,
} from '../../declaration/upgradeRelease.ts';
import { validateContractExtensions } from '../../declaration/validateContractExtensions.ts';
import { validateReleaseContinuations } from '../../declaration/validateReleaseContinuations.ts';
import { VersionSchema } from '../../declaration/VersionSchema.ts';
import {
  OwnerReleaseLayerSchema,
  type IAggregateGuardRequirements,
  type IOwnerActorRequirements,
  type IOwnerContractRequirements,
  type IOwnerOperationRequirements,
  type IOwnerReleaseLayer,
  type IOwnerReleaseLayerProps,
  type IRequiredOwnerServices,
  type IUpgradeLayerProps,
} from '../../execution/ownerReleaseLayer.ts';
import { assertValidModels } from '../../models/assertValidModels.ts';
import { Model } from '../../models/defineModel.ts';
import { isModel } from '../../models/make/makeModel.ts';
import type {
  IAnyModels,
  IAssertValidModels,
  IModel,
} from '../../models/types.ts';
import {
  AggregateApiGrantSchema,
  type IAggregateApiGrant,
} from '../../system/aggregateApiGrants.ts';
import {
  AggregateRelease,
  AggregateReleaseSchema,
} from '../AggregateReleaseSchema.ts';
import type { IAggregateRelease, IAnyAggregateRelease } from '../types.ts';

const CanonicalModelSchema = Schema.declare((input: unknown): input is IModel =>
  isModel(input),
);
const CanonicalContractSchema = Schema.declare(
  (input: unknown): input is IAggregateContracts[string] =>
    isAggregateContract(input),
);

const AggregateReleasePropsSchema = Schema.Struct({
  aggregateApiGrants: Schema.optionalKey(Schema.Array(AggregateApiGrantSchema)),
  api: Schema.optionalKey(ReleaseApiSchema),
  layer: Schema.optionalKey(OwnerReleaseLayerSchema),
  contracts: Schema.optionalKey(
    Schema.Record(Schema.String, CanonicalContractSchema),
  ),
  guards: Schema.optionalKey(Schema.Record(Schema.String, OwnerGuardsSchema)),
  version: VersionSchema,
  branchFrom: Schema.optionalKey(AggregateReleaseSchema),
  rebuildFrom: Schema.optionalKey(AggregateReleaseSchema),
  models: Schema.optionalKey(
    Schema.Record(Schema.String, CanonicalModelSchema),
  ),
  system: Schema.optionalKey(
    Schema.Record(Schema.String, CanonicalContractSchema),
  ),
  external: Schema.optionalKey(
    Schema.Record(Schema.String, CanonicalContractSchema),
  ),
  extensions: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.declare(isAggregateContractExtension)),
  ),
  actors: Schema.Record(Schema.String, AggregateActorReleaseSchema),
}).check(
  Schema.makeFilter(
    props =>
      props.branchFrom === undefined ||
      props.rebuildFrom === undefined ||
      'An Aggregate release can only name one predecessor',
  ),
);

type IGuardKeys<
  GUARDS,
  ACTORS extends IAnyAggregateRelease['actors'],
  PREVIOUS = {},
> = {
  [N in keyof GUARDS]: GUARDS[N] extends null
    ? N extends keyof PREVIOUS
      ? null
      : never
    : N extends keyof ACTORS
      ? Record<
          Exclude<
            keyof GUARDS[N],
            | keyof ACTORS[N]['contracts']
            | (N extends keyof PREVIOUS
                ? keyof NonNullable<PREVIOUS[N]>
                : never)
          >,
          never
        >
      : never;
};

export function makeAggregate<
  const NAME extends string,
  const MODELS extends IAnyModels = {},
  const SYSTEM extends IAggregateContracts = {},
  const EXTERNAL extends IAggregateContracts = {},
  const ACTORS extends IAnyAggregateRelease['actors'] = {},
  const VERSION extends number = number,
  const GUARDS extends Readonly<
    Record<string, Readonly<Record<string, unknown>>>
  > = {},
  const CONTRACTS extends IAggregateContracts = {},
  const EXTENSIONS extends Readonly<
    Record<string, IAggregateContractExtension>
  > = {},
  const API extends IReleaseApi<NoInfer<MODELS>> = {},
  const LAYER extends IOwnerReleaseLayer = IOwnerReleaseLayer,
>(
  props: {
    definition: Readonly<{ name: NAME }>;
    layer?: LAYER;
    branchFrom?: never;
    rebuildFrom?: never;
    version: VERSION;
    aggregateApiGrants?: readonly IAggregateApiGrant[];
    api?: IReleaseApiDefinition<MODELS, API>;
    contracts?: CONTRACTS;
    models?: MODELS & IAssertValidModels<NoInfer<MODELS>>;
    system?: SYSTEM & IUnscheduledGrants<NoInfer<SYSTEM>>;
    external?: EXTERNAL & IUnscheduledGrants<NoInfer<EXTERNAL>>;
    extensions?: EXTENSIONS & {
      [K in keyof EXTENSIONS]: { source: { commandName: K } };
    };
    guards?: GUARDS &
      IGuardKeys<NoInfer<GUARDS>, NoInfer<ACTORS>> & {
        readonly [K in keyof NoInfer<ACTORS>]?: IOwnerGuards<
          NoInfer<ACTORS[K]['contracts']>,
          NoInfer<MODELS>,
          NoInfer<ACTORS[K]['claimsSchema']['Type']>,
          'aggregate',
          unknown
        >;
      };
    actors: ACTORS & {
      [K in keyof ACTORS]: {
        name: K;
        capturedSelections: {
          [M in keyof ACTORS[K]['capturedSelections']]: {
            model: M extends keyof MODELS ? MODELS[M] : never;
          };
        };
      };
    };
  } & IOwnerReleaseLayerProps<
    | IAggregateGuardRequirements<NoInfer<GUARDS>>
    | IRequiredOwnerServices<
        Effect.Services<
          ReturnType<NoInfer<EXTENSIONS>[keyof EXTENSIONS]['evaluate']>
        >
      >
    | IOwnerOperationRequirements<
        NoInfer<EXTENSIONS>[keyof EXTENSIONS]['operations']
      >
    | IOwnerContractRequirements<NoInfer<SYSTEM>>
    | IOwnerContractRequirements<NoInfer<EXTERNAL>>
    | IOwnerContractRequirements<NoInfer<CONTRACTS>>
    | IOwnerActorRequirements<NoInfer<ACTORS>>
  >,
): IAggregateRelease<
  NAME,
  MODELS,
  ACTORS,
  VERSION,
  GUARDS,
  IGrantedContracts<
    SYSTEM | EXTERNAL | ACTORS[keyof ACTORS]['contracts'] | CONTRACTS
  >,
  SYSTEM,
  EXTERNAL,
  { readonly branchFrom?: never; readonly rebuildFrom?: never },
  API,
  LAYER,
  EXTENSIONS
>;

export function makeAggregate({
  definition,
  ...props
}: {
  definition: { name: string };
}): unknown {
  if ('branchFrom' in props || 'rebuildFrom' in props) {
    throw new Error('Use upgradeAggregate to name a predecessor');
  }
  return constructAggregate(definition, props);
}

type IGuardPatch = Readonly<
  Record<string, Readonly<Record<string, unknown>> | null>
>;
type IUpdatedGuards<
  FROM extends IAnyAggregateRelease,
  PATCH extends IGuardPatch,
> = IPatched<
  FROM['guards'],
  {
    [N in keyof PATCH]: PATCH[N] extends null
      ? null
      : IPatched<
          N extends keyof FROM['guards'] ? NonNullable<FROM['guards'][N]> : {},
          PATCH[N]
        >;
  }
>;

type IAggregateGuardChanges<
  FROM extends IAnyAggregateRelease,
  ACTORS extends IAnyAggregateRelease['actors'],
  MODELS extends IAnyModels,
> = {
  [N in keyof ACTORS]?:
    | (IKeyedChanges<
        IOwnerGuards<
          ACTORS[N]['contracts'],
          MODELS,
          ACTORS[N]['claimsSchema']['Type'],
          'aggregate',
          unknown
        >
      > & {
        [K in Exclude<
          N extends keyof FROM['guards']
            ? keyof NonNullable<FROM['guards'][N]>
            : never,
          keyof ACTORS[N]['contracts']
        >]?: null;
      })
    | null;
} & { [N in Exclude<keyof FROM['actors'], keyof ACTORS>]?: null };

export function upgradeAggregate<
  const VERSION extends number,
  const BRANCH extends IAnyAggregateRelease = never,
  const REBUILD extends IAnyAggregateRelease = never,
  const MODELS extends IPatch<IAnyModels> = {},
  const BINDINGS extends IAnyAggregateRelease['actors'] = {},
  const ACTORS extends IActorChanges<IAnyAggregateRelease['actors'][string]> =
    {},
  const SYSTEM extends IPatch<IAggregateContracts> = {},
  const EXTERNAL extends IPatch<IAggregateContracts> = {},
  const CONTRACTS extends IPatch<IAggregateContracts> = {},
  const EXTENSIONS extends IPatch<IAnyAggregateRelease['extensions']> = {},
  const API extends IPatch<IReleaseApi> = {},
  const GUARDS extends IGuardPatch = {},
  FROM extends IAnyAggregateRelease = BRANCH | REBUILD,
  GRANTED extends IAnyAggregateRelease['actors'] = IPatched<
    FROM['actors'],
    BINDINGS
  >,
  NEXT_ACTORS extends IAnyAggregateRelease['actors'] = IAdoptedActors<
    FROM,
    ACTORS
  >,
  NEXT_MODELS extends IAnyModels = IReleaseModels<FROM, NEXT_ACTORS, MODELS>,
  NEXT_SYSTEM extends IAggregateContracts = IPatched<FROM['system'], SYSTEM>,
  NEXT_EXTERNAL extends IAggregateContracts = IPatched<
    FROM['external'],
    EXTERNAL
  >,
  NEXT_CONTRACTS extends IAggregateContracts = IReleaseContracts<
    FROM,
    NEXT_ACTORS,
    NEXT_SYSTEM,
    NEXT_EXTERNAL,
    CONTRACTS
  >,
  NEXT_EXTENSIONS extends IAnyAggregateRelease['extensions'] = IPatched<
    FROM['extensions'],
    EXTENSIONS
  >,
  const LAYER extends IOwnerReleaseLayer = NonNullable<FROM['layer']>,
>(
  props: (
    | { branchFrom: BRANCH; rebuildFrom?: never }
    | { rebuildFrom: REBUILD; branchFrom?: never }
  ) & {
    version: VERSION;
    definition?: never;
    layer?: LAYER;
    aggregateApiGrants?: readonly IAggregateApiGrant[];
    models?: MODELS & IExistingRemovals<FROM['models'], MODELS>;
    // Infer the guard inputs before TypeScript contextually types selection callbacks.
    actors?: ACTORS & {
      [K in keyof BINDINGS]: { actor: BINDINGS[K] } | BINDINGS[K] | null;
    } & IExistingRemovals<FROM['actors'], ACTORS>;
    system?: SYSTEM &
      IExistingRemovals<FROM['system'], SYSTEM> &
      IUnscheduledGrants<IPatched<{}, SYSTEM>>;
    external?: EXTERNAL &
      IExistingRemovals<FROM['external'], EXTERNAL> &
      IUnscheduledGrants<IPatched<{}, EXTERNAL>>;
    contracts?: CONTRACTS & IExistingRemovals<FROM['contracts'], CONTRACTS>;
    extensions?: EXTENSIONS & IExistingRemovals<FROM['extensions'], EXTENSIONS>;
    api?: API &
      IExistingRemovals<FROM['api'], API> &
      IReleaseApiDefinition<NEXT_MODELS, IPatched<{}, API>>;
    guards?: GUARDS &
      IGuardKeys<NoInfer<GUARDS>, NoInfer<GRANTED>, FROM['guards']> &
      IAggregateGuardChanges<
        NoInfer<FROM>,
        NoInfer<GRANTED>,
        NoInfer<NEXT_MODELS>
      >;
  } & ([NEXT_MODELS] extends [IAssertValidModels<NEXT_MODELS>]
      ? unknown
      : { models: never }) &
    IUpgradeLayerProps<
      FROM,
      | IAggregateGuardRequirements<IUpdatedGuards<FROM, NoInfer<GUARDS>>>
      | IRequiredOwnerServices<
          Effect.Services<
            ReturnType<
              NoInfer<NEXT_EXTENSIONS>[keyof NEXT_EXTENSIONS]['evaluate']
            >
          >
        >
      | IOwnerOperationRequirements<
          NoInfer<NEXT_EXTENSIONS>[keyof NEXT_EXTENSIONS]['operations']
        >
      | IOwnerContractRequirements<NoInfer<NEXT_CONTRACTS>>
      | IOwnerActorRequirements<NoInfer<NEXT_ACTORS>>
    >,
): IAggregateRelease<
  FROM['name'],
  NEXT_MODELS,
  NEXT_ACTORS,
  VERSION,
  IUpdatedGuards<FROM, GUARDS>,
  NEXT_CONTRACTS,
  NEXT_SYSTEM,
  NEXT_EXTERNAL,
  [REBUILD] extends [never]
    ? { readonly branchFrom: FROM; readonly rebuildFrom?: never }
    : { readonly rebuildFrom: FROM; readonly branchFrom?: never },
  IPatched<FROM['api'], API>,
  LAYER,
  NEXT_EXTENSIONS
>;
export function upgradeAggregate(
  props: IPredecessor<IAnyAggregateRelease> & {
    guards?: Readonly<Record<string, unknown>>;
  },
): unknown {
  const from = Schema.decodeUnknownSync(AggregateReleaseSchema)(
    predecessor(props),
  );
  const { branchFrom, rebuildFrom, guards, ...changes } = props;
  const inherited = upgradeRelease(from, changes, AggregateActorReleaseSchema);
  const guardChanges = Schema.decodeUnknownSync(
    Schema.Record(
      Schema.String,
      Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
    ),
  )(guards ?? {});
  const nextGuards = mapValues(guardChanges, (patch, name) =>
    patch === null
      ? null
      : patchRecord<unknown>(from.guards[name] ?? {}, patch),
  );
  const inheritedGuards = patchRecord<unknown>(from.guards, nextGuards);
  mapValues(from.guards, (previous, name) => {
    const actor = inherited.actors[name];
    const original = from.actors[name];
    const current = inheritedGuards[name];
    if (previous && actor && original && current) {
      assertInheritedGuardInputs(
        original,
        actor,
        previous,
        Schema.decodeUnknownSync(OwnerGuardsSchema)(current),
      );
    }
  });
  return constructAggregate(from.definition, {
    ...inherited,
    ...(branchFrom === undefined ? { rebuildFrom } : { branchFrom }),
    guards: inheritedGuards,
  });
}

function constructAggregate(
  identity: Readonly<{
    name: string;
  }>,
  props: unknown,
): unknown {
  if (typeof props === 'object' && props !== null) {
    const models = 'models' in props ? props.models : undefined;
    if (typeof models === 'object' && models !== null) {
      mapValues(models, value =>
        assertSameCoreInstance({ value, expected: Model, kind: 'Model' }),
      );
    }
  }
  const decodedProps = Schema.decodeUnknownSync(AggregateReleasePropsSchema, {
    onExcessProperty: 'error',
  })(props);
  const decodedRelease = {
    ...decodedProps,
    ...Schema.decodeUnknownSync(
      Schema.Struct({
        name: AuthoredNameSchema,
      }),
      { onExcessProperty: 'error' },
    )(identity),
  };
  const {
    name,
    version,
    layer,
    branchFrom,
    rebuildFrom,
    actors,
    contracts: declaredContracts = {},
    system = {},
    external = {},
    extensions = {},
  } = decodedRelease;
  const models = { ...decodedRelease.models };
  assertValidModels({ models, context: `Aggregate ${name}@${version}` });
  const contracts = assembleOwnerContracts({
    actors,
    declaredContracts,
    system,
    external,
  });
  validateContractExtensions(extensions, contracts, models);
  const systemGrants: IAggregateContracts = Object.assign(
    Object.create(null),
    system,
  );
  const externalGrants: IAggregateContracts = Object.assign(
    Object.create(null),
    external,
  );
  const fields = {
    aggregateApiGrants: decodedRelease.aggregateApiGrants ?? [],
    api: { ...decodedRelease.api },
    guards: mapValues(decodedRelease.guards ?? {}, guards => ({ ...guards })),
    definition: identity,
    name,
    version,
    ...(layer === undefined ? {} : { layer }),
    ...(branchFrom === undefined ? {} : { branchFrom }),
    ...(rebuildFrom === undefined ? {} : { rebuildFrom }),
    models,
    contracts,
    system: systemGrants,
    external: externalGrants,
    extensions: { ...extensions },
    actors: { ...actors },
  };
  validateReleaseContinuations(fields, declaredContracts);
  const aggregateRelease = Object.assign(new AggregateRelease(), fields);
  return aggregateRelease;
}
