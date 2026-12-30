import type * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import { ServiceActorReleaseSchema } from '../../actor/constructActor.ts';
import { assertSameCoreInstance } from '../../assertSameCoreInstance.ts';
import { isServiceContract } from '../../contracts/make/constructContractRelease.ts';
import {
  isServiceContractExtension,
  type IServiceContractExtension,
} from '../../contracts/makeServiceContractExtension.ts';
import type {
  IGrantedContracts,
  IServiceContracts,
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
  AggregateSubscriptionSchema,
  bindSubscriptions,
  serviceDeclarations as declarations,
  inheritedSelectionGrants,
  subscriptionModels,
  type IAggregateSubscriptions,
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
import '@zerospin/server-only';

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
import {
  type IAggregateSourceModels,
  type IFlatModels,
  type ISubscriptionModels,
} from '../../models/selectionModels.ts';
import type {
  IAnyModels,
  IAssertValidModels,
  IModel,
} from '../../models/types.ts';
import type { IAnyServiceActorRelease } from '../../serviceActor/types.ts';
import {
  AggregateApiGrantSchema,
  type IAggregateApiGrant,
} from '../../system/aggregateApiGrants.ts';
import type { IAnyServiceRelease, IServiceRelease } from '../types.ts';

import { bindServiceSubscriptions } from './bindServiceSubscriptions.ts';

type ISubscribedModels<SOURCES> = IAggregateSourceModels<
  IFlatModels<ISubscriptionModels<SOURCES>>
>;

const CanonicalModelSchema = Schema.declare((input: unknown): input is IModel =>
  isModel(input),
);
const CanonicalContractSchema = Schema.declare(
  (input: unknown): input is IServiceContracts[string] =>
    isServiceContract(input),
);

class ServiceRelease {}

export const ServiceReleaseSchema = Schema.declare(
  (input: unknown): input is IAnyServiceRelease =>
    input instanceof ServiceRelease,
);
const ServiceReleasePropsSchema = Schema.Struct({
  aggregateApiGrants: Schema.optionalKey(Schema.Array(AggregateApiGrantSchema)),
  api: Schema.optionalKey(ReleaseApiSchema),
  layer: Schema.optionalKey(OwnerReleaseLayerSchema),
  contracts: Schema.optionalKey(
    Schema.Record(Schema.String, CanonicalContractSchema),
  ),
  version: VersionSchema,
  branchFrom: Schema.optionalKey(ServiceReleaseSchema),
  rebuildFrom: Schema.optionalKey(ServiceReleaseSchema),
  models: Schema.Record(Schema.String, CanonicalModelSchema),
  subscriptions: Schema.optionalKey(
    Schema.Record(Schema.NonEmptyString, AggregateSubscriptionSchema),
  ),
  external: Schema.optionalKey(
    Schema.Record(Schema.String, CanonicalContractSchema),
  ),
  extensions: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.declare(isServiceContractExtension)),
  ),
  actors: Schema.optionalKey(
    Schema.Record(Schema.String, ServiceActorReleaseSchema),
  ),
}).check(
  Schema.makeFilter(
    props =>
      props.branchFrom === undefined ||
      props.rebuildFrom === undefined ||
      'A Service release can only name one predecessor',
  ),
);
/** Construct one complete service release from canonical declarations. */
export function makeService<
  const NAME extends string,
  const MODELS extends IAnyModels,
  const EXTERNAL extends IServiceContracts = {},
  const ACTORS extends Readonly<Record<string, IAnyServiceActorRelease>> = {},
  const VERSION extends number = number,
  const CONTRACTS extends IServiceContracts = {},
  const EXTENSIONS extends Readonly<Record<string, IServiceContractExtension>> =
    {},
  const SOURCES extends IAggregateSubscriptions = {},
  const API extends IReleaseApi<NoInfer<MODELS & ISubscribedModels<SOURCES>>> =
    {},
  const LAYER extends IOwnerReleaseLayer = IOwnerReleaseLayer,
>(
  props: {
    definition: Readonly<{ name: NAME }>;
    branchFrom?: never;
    rebuildFrom?: never;
    layer?: LAYER;
    version: VERSION;
    aggregateApiGrants?: readonly IAggregateApiGrant[];
    api?: IReleaseApiDefinition<MODELS & ISubscribedModels<SOURCES>, API>;
    contracts?: CONTRACTS;
    models: MODELS & IAssertValidModels<NoInfer<MODELS>>;
    subscriptions?: SOURCES;
    external?: EXTERNAL & IUnscheduledGrants<NoInfer<EXTERNAL>>;
    extensions?: EXTENSIONS & {
      [K in keyof EXTENSIONS]: { source: { commandName: K } };
    };
    actors?: ACTORS & {
      [K in keyof ACTORS]: {
        name: K;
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
): IServiceRelease<
  NAME,
  MODELS & ISubscribedModels<SOURCES>,
  IGrantedContracts<
    | EXTERNAL
    | ACTORS[keyof ACTORS]['contracts']
    | ACTORS[keyof ACTORS]['deprecated']['contracts']
    | CONTRACTS
  >,
  ACTORS,
  VERSION,
  EXTERNAL,
  { readonly branchFrom?: never; readonly rebuildFrom?: never },
  API,
  LAYER,
  EXTENSIONS,
  ISubscriptionModels<SOURCES>,
  SOURCES
>;

export function makeService({
  definition,
  ...props
}: {
  definition: { name: string };
}): unknown {
  if ('branchFrom' in props || 'rebuildFrom' in props) {
    throw new Error('Use upgradeService to name a predecessor');
  }
  return constructService(definition, props);
}

type INextSubscriptions<FROM extends IAnyServiceRelease, SOURCES> = Omit<
  FROM['subscriptions'],
  keyof SOURCES
> &
  ISubscriptionModels<SOURCES>;

export function upgradeService<
  const VERSION extends number,
  const BRANCH extends IAnyServiceRelease = never,
  const REBUILD extends IAnyServiceRelease = never,
  const MODELS extends IPatch<IAnyModels> = {},
  const SOURCES extends IPatch<IAggregateSubscriptions> = {},
  const ACTORS extends IActorChanges<IAnyServiceRelease['actors'][string]> = {},
  const EXTERNAL extends IPatch<IServiceContracts> = {},
  const CONTRACTS extends IPatch<IServiceContracts> = {},
  const EXTENSIONS extends IPatch<IAnyServiceRelease['extensions']> = {},
  const API extends IPatch<IReleaseApi> = {},
  FROM extends IAnyServiceRelease = BRANCH | REBUILD,
  NEXT_ACTORS extends IAnyServiceRelease['actors'] = IAdoptedActors<
    FROM,
    ACTORS
  >,
  NEXT_MODELS extends IAnyModels = Omit<
    IReleaseModels<FROM, NEXT_ACTORS, MODELS>,
    Exclude<keyof IFlatModels<FROM['subscriptions']>, keyof MODELS>
  > &
    IAggregateSourceModels<IFlatModels<INextSubscriptions<FROM, SOURCES>>>,
  NEXT_EXTERNAL extends IServiceContracts = IPatched<
    FROM['external'],
    EXTERNAL
  >,
  NEXT_CONTRACTS extends IServiceContracts = IReleaseContracts<
    FROM,
    NEXT_ACTORS,
    NEXT_EXTERNAL,
    CONTRACTS
  >,
  NEXT_EXTENSIONS extends IAnyServiceRelease['extensions'] = IPatched<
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
    actors?: ACTORS & IExistingRemovals<FROM['actors'], ACTORS>;
    external?: EXTERNAL &
      IExistingRemovals<FROM['external'], EXTERNAL> &
      IUnscheduledGrants<IPatched<{}, EXTERNAL>>;
    contracts?: CONTRACTS & IExistingRemovals<FROM['contracts'], CONTRACTS>;
    extensions?: EXTENSIONS & IExistingRemovals<FROM['extensions'], EXTENSIONS>;
    api?: API &
      IExistingRemovals<FROM['api'], API> &
      IReleaseApiDefinition<NEXT_MODELS, IPatched<{}, API>>;
  } & ([NEXT_MODELS] extends [
      IAssertValidModels<
        Omit<NEXT_MODELS, keyof IFlatModels<INextSubscriptions<FROM, SOURCES>>>
      >,
    ]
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
): IServiceRelease<
  FROM['name'],
  NEXT_MODELS,
  NEXT_CONTRACTS,
  NEXT_ACTORS,
  VERSION,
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
export function upgradeService(
  props: IPredecessor<IAnyServiceRelease> & { subscriptions?: unknown },
): unknown {
  const from = Schema.decodeUnknownSync(ServiceReleaseSchema)(
    predecessor(props),
  );
  const { branchFrom, rebuildFrom, subscriptions: patch, ...changes } = props;
  const declaration = declarations.get(from);
  const sources = patchRecord(
    declaration?.sources ?? {},
    Schema.decodeUnknownSync(
      Schema.Record(
        Schema.NonEmptyString,
        Schema.NullOr(AggregateSubscriptionSchema),
      ),
      { onExcessProperty: 'error' },
    )(patch ?? {}),
  );
  const inherited = upgradeRelease(
    from,
    changes,
    ServiceActorReleaseSchema,
    declaration,
    sources,
  );
  return constructService(from.definition, {
    ...inherited,
    subscriptions: sources,
    ...(branchFrom === undefined ? { rebuildFrom } : { branchFrom }),
  });
}

function constructService(
  definition: Readonly<{
    name: string;
  }>,
  props: unknown,
): unknown {
  Schema.decodeUnknownSync(Schema.Struct({ name: AuthoredNameSchema }), {
    onExcessProperty: 'error',
  })(definition);
  if (typeof props === 'object' && props !== null) {
    const models = 'models' in props ? props.models : undefined;
    if (typeof models === 'object' && models !== null) {
      mapValues(models, value =>
        assertSameCoreInstance({ value, expected: Model, kind: 'Model' }),
      );
    }
  }
  const decodedProps = Schema.decodeUnknownSync(ServiceReleasePropsSchema, {
    onExcessProperty: 'error',
  })(props);
  const {
    version,
    layer,
    branchFrom,
    rebuildFrom,
    models: declaredModels,
    subscriptions: sources = {},
    external = {},
    extensions = {},
    actors: declaredActors = {},
    contracts: declaredContracts = {},
  } = decodedProps;
  const { name } = definition;
  const subscriptions = bindSubscriptions(sources);
  const selected = subscriptionModels(subscriptions);
  const authored = {
    actors: declaredActors,
    models: declaredModels,
    sources,
  };
  const previous = branchFrom ?? rebuildFrom;
  const original = previous && declarations.get(previous);
  if (branchFrom) {
    mapValues(sources, ({ aggregate }, actorName) => {
      if (original?.sources[actorName]?.aggregate !== aggregate) {
        throw new Error(
          `Service subscription ${actorName} requires rebuildFrom to change Aggregate`,
        );
      }
    });
  }
  const { models, actors, contracts } = bindServiceSubscriptions({
    ...authored,
    subscriptions,
    selected,
    contracts: assembleOwnerContracts({
      actors: declaredActors,
      declaredContracts,
      external,
    }),
    version,
    extensions,
    previous,
    inherited: inheritedSelectionGrants(
      sources,
      original,
      source => source.aggregate,
      declaredActors.system,
      previous?.actors.system,
    ),
  });
  assertValidModels({ models, context: `Service ${name}@${version}` });
  validateContractExtensions(extensions, contracts, models);
  const externalGrants: IServiceContracts = Object.assign(
    Object.create(null),
    external,
  );
  const fields = {
    subscriptions,
    aggregateApiGrants: decodedProps.aggregateApiGrants ?? [],
    api: { ...decodedProps.api },
    extensions: { ...extensions },
    actors: { ...actors },
    definition,
    name,
    version,
    ...(layer === undefined ? {} : { layer }),
    ...(branchFrom === undefined ? {} : { branchFrom }),
    ...(rebuildFrom === undefined ? {} : { rebuildFrom }),
    models,
    contracts,
    external: externalGrants,
  };
  validateReleaseContinuations(fields, declaredContracts);
  const release = Object.assign(new ServiceRelease(), fields);
  if (Object.keys(subscriptions).length) declarations.set(release, authored);
  return release;
}
