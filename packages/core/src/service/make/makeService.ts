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
  IServiceContracts,
  IUnscheduledGrants,
} from '../../contracts/types.ts';
import { AuthoredNameSchema } from '../../declaration/AuthoredNameSchema.ts';
import {
  executionContracts,
  resolveDeclaredContracts,
  type IExplicitContracts,
  type IOrdinaryExecutionInventory,
  type IScheduledContractPatch,
  type IScheduledContracts,
  type ITrustedContractPatch,
  type ITrustedContracts,
} from '../../declaration/executionContracts.ts';
import {
  OwnerEvaluatedCommandHookSchema,
  type IOwnerEvaluatedCommandHook,
} from '../../declaration/ownerEvaluatedCommandHook.ts';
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
  validateSubscriptionModels,
  type IAggregateSubscriptions,
} from '../../declaration/subscriptions.ts';
import {
  predecessor,
  upgradeRelease,
  type IActorBindings,
  type IActorChanges,
  type IAdoptedActors,
  type IPredecessor,
} from '../../declaration/upgradeRelease.ts';
import '@zerospin/server-only';

import {
  validateContractExtensions,
  type IRequireRecordingExtensions,
} from '../../declaration/validateContractExtensions.ts';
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
import { makeAggregatePublisherSubscriptionContracts } from '../../models/makeSubscriptionContracts.ts';
import {
  subscriptionModels,
  type IVisibleModels,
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
  endSupport: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  deprecatedContracts: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  onEvaluatedCommand: Schema.optionalKey(OwnerEvaluatedCommandHookSchema),
  scheduledContracts: Schema.optionalKey(
    Schema.Record(Schema.String, CanonicalContractSchema),
  ),
  scheduled: Schema.optionalKey(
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
    Schema.Record(Schema.String, ServiceActorReleaseSchema).check(
      Schema.makeFilter(
        actors =>
          !Object.hasOwn(actors, 'system') || 'Reserved Actor key system',
      ),
    ),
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
  const HOOK_CONTRACTS extends IServiceContracts = {},
  const EXTENSIONS extends Readonly<Record<string, IServiceContractExtension>> =
    {},
  const SOURCES extends IAggregateSubscriptions = {},
  const API extends IReleaseApi<NoInfer<IVisibleModels<MODELS, SOURCES>>> = {},
  const LAYER extends IOwnerReleaseLayer = IOwnerReleaseLayer,
>(
  props: {
    definition: Readonly<{ name: NAME }>;
    branchFrom?: never;
    rebuildFrom?: never;
    layer?: LAYER;
    version: VERSION;
    deprecatedContracts?: readonly string[];
    aggregateApiGrants?: readonly IAggregateApiGrant[];
    api?: IReleaseApiDefinition<IVisibleModels<MODELS, SOURCES>, API>;
    contracts?: CONTRACTS & IExplicitContracts<NoInfer<CONTRACTS>>;
    scheduledContracts?: HOOK_CONTRACTS;
    onEvaluatedCommand?: IOwnerEvaluatedCommandHook<
      'service',
      NoInfer<IVisibleModels<MODELS, SOURCES>>,
      NoInfer<HOOK_CONTRACTS>
    >;
    models: MODELS & IAssertValidModels<NoInfer<MODELS>>;
    subscriptions?: SOURCES;
    external?: EXTERNAL & IUnscheduledGrants<NoInfer<EXTERNAL>>;
    extensions?: EXTENSIONS & {
      [K in keyof EXTENSIONS]: { source: { commandName: K } };
    };
    actors?: ACTORS & { system?: never } & {
      [K in keyof ACTORS]: {
        name: K;
      };
    };
  } & IRequireRecordingExtensions<
    IOrdinaryExecutionInventory<
      NoInfer<CONTRACTS & HOOK_CONTRACTS>,
      NoInfer<ACTORS>
    >,
    NoInfer<EXTENSIONS>
  > &
    IOwnerReleaseLayerProps<
      | IRequiredOwnerServices<
          Effect.Services<
            ReturnType<NoInfer<EXTENSIONS>[keyof EXTENSIONS]['evaluate']>
          >
        >
      | IOwnerOperationRequirements<
          NoInfer<EXTENSIONS>[keyof EXTENSIONS]['operations']
        >
      | IOwnerContractRequirements<NoInfer<HOOK_CONTRACTS>>
      | IOwnerContractRequirements<NoInfer<EXTERNAL>>
      | IOwnerContractRequirements<NoInfer<CONTRACTS>>
      | IOwnerActorRequirements<NoInfer<ACTORS>>
    >,
): IServiceRelease<
  NAME,
  MODELS,
  ITrustedContracts<CONTRACTS>,
  ACTORS,
  VERSION,
  EXTERNAL,
  { readonly branchFrom?: never; readonly rebuildFrom?: never },
  API,
  LAYER,
  EXTENSIONS,
  SOURCES,
  IScheduledContracts<CONTRACTS>,
  IOrdinaryExecutionInventory<CONTRACTS & HOOK_CONTRACTS, ACTORS>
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
  if ('scheduled' in props) {
    throw new Error(
      'Register Agent-only contracts in contracts when using makeService',
    );
  }
  return constructService(definition, props);
}

export function upgradeService<
  const VERSION extends number,
  const END_SUPPORT extends readonly string[] = [],
  const BRANCH extends IAnyServiceRelease = never,
  const REBUILD extends IAnyServiceRelease = never,
  const MODELS extends IPatch<IAnyModels> = {},
  const SOURCES extends IPatch<IAggregateSubscriptions> = {},
  const BINDINGS extends IAnyServiceRelease['actors'] = {},
  const ACTORS extends IActorChanges<IAnyServiceRelease['actors'][string]> = {},
  const EXTERNAL extends IPatch<IServiceContracts> = {},
  const CONTRACTS extends IPatch<IServiceContracts> = {},
  const HOOK_CONTRACTS extends IServiceContracts = {},
  const SCHEDULED extends IPatch<IServiceContracts> = {},
  const EXTENSIONS extends IPatch<IAnyServiceRelease['extensions']> = {},
  const API extends IPatch<IReleaseApi> = {},
  FROM extends IAnyServiceRelease = BRANCH | REBUILD,
  NEXT_ACTORS extends IAnyServiceRelease['actors'] = IAdoptedActors<
    FROM,
    ACTORS
  >,
  NEXT_MODELS extends IAnyModels = IPatched<FROM['models'], MODELS>,
  NEXT_EXTERNAL extends IServiceContracts = IPatched<
    FROM['external'],
    EXTERNAL
  >,
  NEXT_CONTRACTS extends IServiceContracts = IPatched<
    FROM['contracts'],
    CONTRACTS
  >,
  NEXT_SCHEDULED extends IServiceContracts = IPatched<
    FROM['scheduled'],
    SCHEDULED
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
    endSupport?: END_SUPPORT;
    deprecatedContracts?: readonly string[];
    definition?: never;
    layer?: LAYER;
    aggregateApiGrants?: readonly IAggregateApiGrant[];
    models?: MODELS & IExistingRemovals<FROM['models'], MODELS>;
    subscriptions?: SOURCES & IExistingRemovals<FROM['subscriptions'], SOURCES>;
    actors?: ACTORS & { system?: never } & IActorBindings<BINDINGS> &
      IExistingRemovals<FROM['actors'], ACTORS>;
    external?: EXTERNAL &
      IExistingRemovals<FROM['external'], EXTERNAL> &
      IUnscheduledGrants<IPatched<{}, EXTERNAL>>;
    contracts?: CONTRACTS &
      ITrustedContractPatch<NoInfer<CONTRACTS>> &
      IExistingRemovals<FROM['contracts'], CONTRACTS>;
    scheduledContracts?: HOOK_CONTRACTS;
    onEvaluatedCommand?: IOwnerEvaluatedCommandHook<
      'service',
      NoInfer<
        IVisibleModels<NEXT_MODELS, IPatched<FROM['subscriptions'], SOURCES>>
      >,
      NoInfer<HOOK_CONTRACTS>
    >;
    scheduled?: SCHEDULED &
      IScheduledContractPatch<NoInfer<SCHEDULED>> &
      IExistingRemovals<FROM['scheduled'], SCHEDULED>;
    extensions?: EXTENSIONS & IExistingRemovals<FROM['extensions'], EXTENSIONS>;
    api?: API &
      IExistingRemovals<FROM['api'], API> &
      IReleaseApiDefinition<
        IVisibleModels<NEXT_MODELS, IPatched<FROM['subscriptions'], SOURCES>>,
        IPatched<{}, API>
      >;
  } & ([NEXT_MODELS] extends [IAssertValidModels<NEXT_MODELS>]
      ? unknown
      : { models: never }) &
    IRequireRecordingExtensions<
      IOrdinaryExecutionInventory<
        NoInfer<NEXT_CONTRACTS & HOOK_CONTRACTS>,
        NoInfer<NEXT_ACTORS>,
        NoInfer<END_SUPPORT>[number],
        NoInfer<FROM>
      >,
      NoInfer<EXTENSIONS>,
      NoInfer<FROM['extensions']>
    > &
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
      | IOwnerContractRequirements<NoInfer<HOOK_CONTRACTS>>
      | IOwnerContractRequirements<NoInfer<NEXT_EXTERNAL>>
      | IOwnerContractRequirements<NoInfer<NEXT_CONTRACTS>>
      | IOwnerContractRequirements<NoInfer<NEXT_SCHEDULED>>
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
  IPatched<FROM['subscriptions'], SOURCES>,
  NEXT_SCHEDULED,
  IOrdinaryExecutionInventory<
    NEXT_CONTRACTS & HOOK_CONTRACTS,
    NEXT_ACTORS,
    END_SUPPORT[number],
    FROM
  >
>;
export function upgradeService(
  props: IPredecessor<IAnyServiceRelease> & { subscriptions?: unknown },
): unknown {
  const from = Schema.decodeUnknownSync(ServiceReleaseSchema)(
    predecessor(props),
  );
  const { branchFrom, rebuildFrom, subscriptions: patch, ...changes } = props;
  const sources = patchRecord<typeof AggregateSubscriptionSchema.Type>(
    from.subscriptions,
    Schema.decodeUnknownSync(
      Schema.Record(
        Schema.NonEmptyString,
        Schema.NullOr(AggregateSubscriptionSchema),
      ),
      { onExcessProperty: 'error' },
    )(patch ?? {}),
  );
  const inherited = upgradeRelease(from, changes, ServiceActorReleaseSchema);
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
    models,
    subscriptions: sources = {},
    external = {},
    extensions = {},
    endSupport = [],
    deprecatedContracts = [],
    actors: declaredActors = {},
    contracts: declaredContracts = {},
    scheduled: declaredScheduled,
    scheduledContracts,
    onEvaluatedCommand,
  } = decodedProps;
  const { name } = definition;
  const subscriptions = bindSubscriptions(
    sources,
    makeAggregatePublisherSubscriptionContracts,
  );
  const modelsByPublisher = mapValues(
    subscriptions,
    source => source.actor.exposedModels,
  );
  const selected = subscriptionModels(modelsByPublisher);
  const { contracts, scheduled } = resolveDeclaredContracts(
    declaredContracts,
    declaredScheduled,
  );
  if (scheduledContracts && !onEvaluatedCommand) {
    throw new Error('Owner schedule grants require onEvaluatedCommand');
  }
  const inventory = executionContracts({
    branchFrom,
    rebuildFrom,
    contracts,
    scheduled,
    ...(scheduledContracts ? { scheduledContracts } : {}),
    endSupport,
    deprecatedContracts,
    actors: declaredActors,
    external,
    extensions,
  });
  validateSubscriptionModels({
    owned: models,
    selected,
    contracts: inventory,
    extensions,
  });
  if (Object.keys(modelsByPublisher).length) {
    mapValues(declaredActors, actor =>
      mapValues(actor.capturedSelections, selection =>
        selection.validateIdFilters(selected),
      ),
    );
  }
  const visible = { ...models, ...selected };
  assertValidModels({
    models: visible,
    aggregateModels: selected,
    context: `Service ${name}@${version}`,
  });
  validateContractExtensions(extensions, inventory, visible);
  const externalGrants: IServiceContracts = Object.assign(
    Object.create(null),
    external,
  );
  const fields = {
    subscriptions,
    aggregateApiGrants: decodedProps.aggregateApiGrants ?? [],
    api: { ...decodedProps.api },
    extensions: { ...extensions },
    actors: { ...declaredActors },
    definition,
    name,
    version,
    ...(layer === undefined ? {} : { layer }),
    ...(branchFrom === undefined ? {} : { branchFrom }),
    ...(rebuildFrom === undefined ? {} : { rebuildFrom }),
    models: Object.freeze(models),
    contracts,
    scheduled,
    ...(scheduledContracts
      ? { scheduledContracts: Object.freeze({ ...scheduledContracts }) }
      : {}),
    ...(onEvaluatedCommand ? { onEvaluatedCommand } : {}),
    endSupport: Object.freeze([...endSupport]),
    deprecatedContracts: Object.freeze([...deprecatedContracts]),
    external: externalGrants,
  };
  return Object.assign(new ServiceRelease(), fields);
}
