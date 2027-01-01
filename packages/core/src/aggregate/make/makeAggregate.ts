import type * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import { AggregateActorReleaseSchema } from '../../actor/constructActor.ts';
import { assertSameCoreInstance } from '../../assertSameCoreInstance.ts';
import { isAggregateContract } from '../../contracts/make/constructContractRelease.ts';
import {
  isAggregateContractExtension,
  type IAggregateContractExtension,
} from '../../contracts/makeAggregateContractExtension.ts';
import '@zerospin/server-only';

import type {
  IAggregateContracts,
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
  bindSubscriptions,
  ServiceSubscriptionSchema,
  validateSubscriptionModels,
  type IServiceSubscriptions,
} from '../../declaration/subscriptions.ts';
import {
  predecessor,
  upgradeRelease,
  type IActorBindings,
  type IActorChanges,
  type IAdoptedActors,
  type IPredecessor,
} from '../../declaration/upgradeRelease.ts';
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
import { makeServicePublisherSubscriptionContracts } from '../../models/makeSubscriptionContracts.ts';
import {
  subscriptionModels,
  type IVisibleModels,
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
  branchFrom: Schema.optionalKey(AggregateReleaseSchema),
  rebuildFrom: Schema.optionalKey(AggregateReleaseSchema),
  models: Schema.optionalKey(
    Schema.Record(Schema.String, CanonicalModelSchema),
  ),
  subscriptions: Schema.optionalKey(
    Schema.Record(Schema.NonEmptyString, ServiceSubscriptionSchema),
  ),
  external: Schema.optionalKey(
    Schema.Record(Schema.String, CanonicalContractSchema),
  ),
  extensions: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.declare(isAggregateContractExtension)),
  ),
  actors: Schema.Record(Schema.String, AggregateActorReleaseSchema).check(
    Schema.makeFilter(
      actors => !Object.hasOwn(actors, 'system') || 'Reserved Actor key system',
    ),
  ),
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
  const HOOK_CONTRACTS extends IAggregateContracts = {},
  const EXTENSIONS extends Readonly<
    Record<string, IAggregateContractExtension>
  > = {},
  const SOURCES extends IServiceSubscriptions = {},
  const API extends IReleaseApi<NoInfer<IVisibleModels<MODELS, SOURCES>>> = {},
  const LAYER extends IOwnerReleaseLayer = IOwnerReleaseLayer,
>(
  props: {
    definition: Readonly<{ name: NAME }>;
    layer?: LAYER;
    branchFrom?: never;
    rebuildFrom?: never;
    version: VERSION;
    deprecatedContracts?: readonly string[];
    aggregateApiGrants?: readonly IAggregateApiGrant[];
    api?: IReleaseApiDefinition<IVisibleModels<MODELS, SOURCES>, API>;
    contracts?: CONTRACTS & IExplicitContracts<NoInfer<CONTRACTS>>;
    scheduledContracts?: HOOK_CONTRACTS;
    onEvaluatedCommand?: IOwnerEvaluatedCommandHook<
      'aggregate',
      NoInfer<IVisibleModels<MODELS, SOURCES>>,
      NoInfer<HOOK_CONTRACTS>
    >;
    models?: MODELS & IAssertValidModels<NoInfer<MODELS>>;
    subscriptions?: SOURCES;
    external?: EXTERNAL & IUnscheduledGrants<NoInfer<EXTERNAL>>;
    extensions?: EXTENSIONS & {
      [K in keyof EXTENSIONS]: { source: { commandName: K } };
    };
    actors: ACTORS & { system?: never } & {
      [K in keyof ACTORS]: {
        name: K;
        capturedSelections: {
          [M in keyof ACTORS[K]['capturedSelections']]: {
            model: M extends keyof IVisibleModels<MODELS, SOURCES>
              ? IVisibleModels<MODELS, SOURCES>[M]
              : never;
          };
        };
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
): IAggregateRelease<
  NAME,
  MODELS,
  ACTORS,
  VERSION,
  ITrustedContracts<CONTRACTS>,
  EXTERNAL,
  { readonly branchFrom?: never; readonly rebuildFrom?: never },
  API,
  LAYER,
  EXTENSIONS,
  SOURCES,
  IScheduledContracts<CONTRACTS>,
  IOrdinaryExecutionInventory<CONTRACTS & HOOK_CONTRACTS, ACTORS>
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
  if ('scheduled' in props) {
    throw new Error(
      'Register Agent-only contracts in contracts when using makeAggregate',
    );
  }
  return constructAggregate(definition, props);
}

export function upgradeAggregate<
  const VERSION extends number,
  const END_SUPPORT extends readonly string[] = [],
  const BRANCH extends IAnyAggregateRelease = never,
  const REBUILD extends IAnyAggregateRelease = never,
  const MODELS extends IPatch<IAnyModels> = {},
  const SOURCES extends IPatch<IServiceSubscriptions> = {},
  const BINDINGS extends IAnyAggregateRelease['actors'] = {},
  const ACTORS extends IActorChanges<IAnyAggregateRelease['actors'][string]> =
    {},
  const EXTERNAL extends IPatch<IAggregateContracts> = {},
  const CONTRACTS extends IPatch<IAggregateContracts> = {},
  const HOOK_CONTRACTS extends IAggregateContracts = {},
  const SCHEDULED extends IPatch<IAggregateContracts> = {},
  const EXTENSIONS extends IPatch<IAnyAggregateRelease['extensions']> = {},
  const API extends IPatch<IReleaseApi> = {},
  FROM extends IAnyAggregateRelease = BRANCH | REBUILD,
  NEXT_ACTORS extends IAnyAggregateRelease['actors'] = IAdoptedActors<
    FROM,
    ACTORS
  >,
  NEXT_MODELS extends IAnyModels = IPatched<FROM['models'], MODELS>,
  NEXT_EXTERNAL extends IAggregateContracts = IPatched<
    FROM['external'],
    EXTERNAL
  >,
  NEXT_CONTRACTS extends IAggregateContracts = IPatched<
    FROM['contracts'],
    CONTRACTS
  >,
  NEXT_SCHEDULED extends IAggregateContracts = IPatched<
    FROM['scheduled'],
    SCHEDULED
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
      'aggregate',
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
  IPatched<FROM['subscriptions'], SOURCES>,
  NEXT_SCHEDULED,
  IOrdinaryExecutionInventory<
    NEXT_CONTRACTS & HOOK_CONTRACTS,
    NEXT_ACTORS,
    END_SUPPORT[number],
    FROM
  >
>;
export function upgradeAggregate(
  props: IPredecessor<IAnyAggregateRelease> & { subscriptions?: unknown },
): unknown {
  const from = Schema.decodeUnknownSync(AggregateReleaseSchema)(
    predecessor(props),
  );
  const { branchFrom, rebuildFrom, subscriptions: patch, ...changes } = props;
  const sources = patchRecord<typeof ServiceSubscriptionSchema.Type>(
    from.subscriptions,
    Schema.decodeUnknownSync(
      Schema.Record(
        Schema.NonEmptyString,
        Schema.NullOr(ServiceSubscriptionSchema),
      ),
      { onExcessProperty: 'error' },
    )(patch ?? {}),
  );
  const inherited = upgradeRelease(from, changes, AggregateActorReleaseSchema);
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
    models = {},
    subscriptions: sources = {},
    contracts: declaredContracts = {},
    scheduled: declaredScheduled,
    scheduledContracts,
    onEvaluatedCommand,
    external = {},
    extensions = {},
    endSupport = [],
    deprecatedContracts = [],
  } = decodedRelease;
  const subscriptions = bindSubscriptions(
    sources,
    makeServicePublisherSubscriptionContracts,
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
  const visible = { ...models, ...selected };
  assertValidModels({
    models: visible,
    serviceModels: selected,
    context: `Aggregate ${name}@${version}`,
  });
  validateContractExtensions(extensions, inventory, visible);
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
    extensions: { ...extensions },
    actors: { ...declaredActors },
  };
  return Object.assign(new AggregateRelease(), fields);
}
