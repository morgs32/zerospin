import type * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import {
  AggregateActorReleaseSchema,
  constructAggregateActor,
} from '../../actor/constructActor.ts';
import { assertSameCoreInstance } from '../../assertSameCoreInstance.ts';
import { defineAggregateContract } from '../../contracts/defineAggregateContract.ts';
import { isAggregateContract } from '../../contracts/make/constructContractRelease.ts';
import {
  isAggregateContractExtension,
  type IAggregateContractExtension,
} from '../../contracts/makeAggregateContractExtension.ts';
import '@zerospin/server-only';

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
  type IPatch,
  type IPatched,
} from '../../declaration/patchRecord.ts';
import {
  ReleaseApiSchema,
  type IReleaseApi,
  type IReleaseApiDefinition,
} from '../../declaration/releaseApi.ts';
import {
  bindSubscriptions,
  aggregateDeclarations as declarations,
  inheritedSelectionGrants,
  ServiceSubscriptionSchema,
  subscriptionModels,
  validateSubscriptionModels,
  type IServiceSubscriptions,
} from '../../declaration/subscriptions.ts';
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
import { makeSelectionContract } from '../../models/makeSelectionContract.ts';
import {
  needsSelectionActor,
  selectionActorProps,
  selectionGroups,
} from '../../models/selectionGroups.ts';
import {
  NamespaceSchema,
  serviceSelectionModels,
  type IFlatModels,
  type ISubscriptionModels,
} from '../../models/selectionModels.ts';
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

type ISelections<S> = ISubscriptionModels<S, false>;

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
  version: VersionSchema,
  branchFrom: Schema.optionalKey(AggregateReleaseSchema),
  rebuildFrom: Schema.optionalKey(AggregateReleaseSchema),
  models: Schema.optionalKey(
    Schema.Record(Schema.String, CanonicalModelSchema),
  ),
  subscriptions: Schema.optionalKey(
    Schema.Record(NamespaceSchema, ServiceSubscriptionSchema),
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

export function makeAggregate<
  const NAME extends string,
  const MODELS extends IAnyModels = {},
  const EXTERNAL extends IAggregateContracts = {},
  const ACTORS extends IAnyAggregateRelease['actors'] = {},
  const VERSION extends number = number,
  const CONTRACTS extends IAggregateContracts = {},
  const EXTENSIONS extends Readonly<
    Record<string, IAggregateContractExtension>
  > = {},
  const SOURCES extends IServiceSubscriptions = {},
  const API extends IReleaseApi<
    NoInfer<MODELS & IFlatModels<ISelections<SOURCES>>>
  > = {},
  const LAYER extends IOwnerReleaseLayer = IOwnerReleaseLayer,
>(
  props: {
    definition: Readonly<{ name: NAME }>;
    layer?: LAYER;
    branchFrom?: never;
    rebuildFrom?: never;
    version: VERSION;
    aggregateApiGrants?: readonly IAggregateApiGrant[];
    api?: IReleaseApiDefinition<
      MODELS & IFlatModels<ISelections<SOURCES>>,
      API
    >;
    contracts?: CONTRACTS;
    models?: MODELS & IAssertValidModels<NoInfer<MODELS>>;
    subscriptions?: SOURCES;
    external?: EXTERNAL & IUnscheduledGrants<NoInfer<EXTERNAL>>;
    extensions?: EXTENSIONS & {
      [K in keyof EXTENSIONS]: { source: { commandName: K } };
    };
    actors: ACTORS & {
      [K in keyof ACTORS]: {
        name: K;
        capturedSelections: {
          [M in keyof ACTORS[K]['capturedSelections']]: {
            model: M extends keyof (MODELS & IFlatModels<ISelections<SOURCES>>)
              ? (MODELS & IFlatModels<ISelections<SOURCES>>)[M]
              : never;
          };
        };
      };
    };
  } & IOwnerReleaseLayerProps<
    | IRequiredOwnerServices<
        Effect.Services<
          ReturnType<NoInfer<EXTENSIONS>[keyof EXTENSIONS]['evaluate']>
        >
      >
    | IOwnerOperationRequirements<
        NoInfer<EXTENSIONS>[keyof EXTENSIONS]['operations']
      >
    | IOwnerContractRequirements<NoInfer<EXTERNAL>>
    | IOwnerContractRequirements<NoInfer<CONTRACTS>>
    | IOwnerActorRequirements<NoInfer<ACTORS>>
  >,
): IAggregateRelease<
  NAME,
  MODELS & IFlatModels<ISelections<SOURCES>>,
  ACTORS,
  VERSION,
  IGrantedContracts<
    | EXTERNAL
    | ACTORS[keyof ACTORS]['contracts']
    | ACTORS[keyof ACTORS]['deprecated']['contracts']
    | CONTRACTS
  >,
  EXTERNAL,
  { readonly branchFrom?: never; readonly rebuildFrom?: never },
  API,
  LAYER,
  EXTENSIONS,
  ISelections<SOURCES>,
  SOURCES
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

type INextSubscriptions<FROM extends IAnyAggregateRelease, SOURCES> = Omit<
  FROM['subscriptions'],
  keyof SOURCES
> &
  ISelections<SOURCES>;

export function upgradeAggregate<
  const VERSION extends number,
  const BRANCH extends IAnyAggregateRelease = never,
  const REBUILD extends IAnyAggregateRelease = never,
  const MODELS extends IPatch<IAnyModels> = {},
  const SOURCES extends IPatch<IServiceSubscriptions> = {},
  const BINDINGS extends IAnyAggregateRelease['actors'] = {},
  const ACTORS extends IActorChanges<IAnyAggregateRelease['actors'][string]> =
    {},
  const EXTERNAL extends IPatch<IAggregateContracts> = {},
  const CONTRACTS extends IPatch<IAggregateContracts> = {},
  const EXTENSIONS extends IPatch<IAnyAggregateRelease['extensions']> = {},
  const API extends IPatch<IReleaseApi> = {},
  FROM extends IAnyAggregateRelease = BRANCH | REBUILD,
  NEXT_ACTORS extends IAnyAggregateRelease['actors'] = IAdoptedActors<
    FROM,
    ACTORS
  >,
  NEXT_MODELS extends IAnyModels = Omit<
    IReleaseModels<FROM, NEXT_ACTORS, MODELS>,
    keyof IFlatModels<FROM['subscriptions']>
  > &
    IFlatModels<INextSubscriptions<FROM, SOURCES>>,
  NEXT_EXTERNAL extends IAggregateContracts = IPatched<
    FROM['external'],
    EXTERNAL
  >,
  NEXT_CONTRACTS extends IAggregateContracts = IReleaseContracts<
    FROM,
    NEXT_ACTORS,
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
    subscriptions?: SOURCES & IExistingRemovals<FROM['subscriptions'], SOURCES>;
    // Infer the guard inputs before TypeScript contextually types selection callbacks.
    actors?: ACTORS & {
      [K in keyof BINDINGS]: { actor: BINDINGS[K] } | BINDINGS[K] | null;
    } & IExistingRemovals<FROM['actors'], ACTORS>;
    external?: EXTERNAL &
      IExistingRemovals<FROM['external'], EXTERNAL> &
      IUnscheduledGrants<IPatched<{}, EXTERNAL>>;
    contracts?: CONTRACTS & IExistingRemovals<FROM['contracts'], CONTRACTS>;
    extensions?: EXTENSIONS & IExistingRemovals<FROM['extensions'], EXTENSIONS>;
    api?: API &
      IExistingRemovals<FROM['api'], API> &
      IReleaseApiDefinition<NEXT_MODELS, IPatched<{}, API>>;
  } & ([NEXT_MODELS] extends [IAssertValidModels<NEXT_MODELS>]
      ? unknown
      : { models: never }) &
    IUpgradeLayerProps<
      FROM,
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
  NEXT_CONTRACTS,
  NEXT_EXTERNAL,
  [REBUILD] extends [never]
    ? { readonly branchFrom: FROM; readonly rebuildFrom?: never }
    : { readonly rebuildFrom: FROM; readonly branchFrom?: never },
  IPatched<FROM['api'], API>,
  LAYER,
  NEXT_EXTENSIONS,
  INextSubscriptions<FROM, SOURCES>,
  IPatched<NonNullable<FROM['__subscriptionSources']>, SOURCES>
>;
export function upgradeAggregate(
  props: IPredecessor<IAnyAggregateRelease> & { subscriptions?: unknown },
): unknown {
  const from = Schema.decodeUnknownSync(AggregateReleaseSchema)(
    predecessor(props),
  );
  const { branchFrom, rebuildFrom, subscriptions: patch, ...changes } = props;
  const declaration = declarations.get(from);
  const sources = patchRecord(
    declaration?.sources ?? {},
    Schema.decodeUnknownSync(
      Schema.Record(NamespaceSchema, Schema.NullOr(ServiceSubscriptionSchema)),
      { onExcessProperty: 'error' },
    )(patch ?? {}),
  );
  const inherited = upgradeRelease(
    from,
    changes,
    AggregateActorReleaseSchema,
    declaration,
  );
  return constructAggregate(from.definition, {
    ...inherited,
    subscriptions: sources,
    ...(branchFrom === undefined ? { rebuildFrom } : { branchFrom }),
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
    actors: declaredActors,
    models: owned = {},
    subscriptions: sources = {},
    contracts: declaredContracts = {},
    external = {},
    extensions = {},
  } = decodedRelease;
  const subscriptions = bindSubscriptions(sources, serviceSelectionModels);
  const selected = subscriptionModels(subscriptions);
  const models = { ...owned, ...selected };
  assertValidModels({ models, context: `Aggregate ${name}@${version}` });
  const declared = assembleOwnerContracts({
    actors: declaredActors,
    declaredContracts,
    external,
  });
  validateSubscriptionModels({
    owned,
    selected,
    contracts: declared,
    extensions,
  });
  const previous = branchFrom ?? rebuildFrom;
  const system = declaredActors.system;
  const inherited = inheritedSelectionGrants(
    sources,
    previous && declarations.get(previous),
    source => source.service,
    system,
    previous?.actors.system,
  );
  const groups = selectionGroups({ subscriptions, system });
  const generated = mapValues(
    groups,
    (selection, command) =>
      inherited.contracts[command] ??
      makeSelectionContract({
        version,
        definition: defineAggregateContract(command),
        selection,
        // Each Aggregate has its own tables, so the Service row ID is already unique.
        initialWhere: () => ({}),
        address: (_model, resourceId) => ({ resourceId, fields: {} }),
      }),
  );
  const actors = { ...declaredActors };
  if (needsSelectionActor(subscriptions, system, previous)) {
    actors.system =
      inherited.system ??
      Schema.decodeUnknownSync(AggregateActorReleaseSchema)(
        constructAggregateActor(
          'system',
          selectionActorProps({
            system,
            version,
            previousVersion: previous?.actors.system?.version,
            selected,
            generated,
          }),
          system,
        ),
      );
  }
  const contracts = { ...declared, ...generated };
  validateContractExtensions(extensions, contracts, models);
  const externalGrants: IAggregateContracts = Object.assign(
    Object.create(null),
    external,
  );
  const fields = {
    subscriptions,
    aggregateApiGrants: decodedRelease.aggregateApiGrants ?? [],
    api: { ...decodedRelease.api },
    definition: identity,
    name,
    version,
    ...(layer === undefined ? {} : { layer }),
    ...(branchFrom === undefined ? {} : { branchFrom }),
    ...(rebuildFrom === undefined ? {} : { rebuildFrom }),
    models,
    contracts,
    external: externalGrants,
    extensions: { ...extensions },
    actors: { ...actors },
  };
  validateReleaseContinuations(fields, declaredContracts);
  const aggregateRelease = Object.assign(new AggregateRelease(), fields);
  if (Object.keys(subscriptions).length) {
    declarations.set(aggregateRelease, {
      models: owned,
      sources,
      actors: declaredActors,
    });
  }
  return aggregateRelease;
}
