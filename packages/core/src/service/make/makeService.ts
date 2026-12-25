import type * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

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
import type {
  IAnyModels,
  IAssertValidModels,
  IModel,
} from '../../models/types.ts';
import { ServiceActorReleaseSchema } from '../../serviceActor/make/constructServiceActorRelease.ts';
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
  version: VersionSchema,
  branchFrom: Schema.optionalKey(ServiceReleaseSchema),
  rebuildFrom: Schema.optionalKey(ServiceReleaseSchema),
  models: Schema.Record(Schema.String, CanonicalModelSchema),
  system: Schema.optionalKey(
    Schema.Record(Schema.String, CanonicalContractSchema),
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
  const SYSTEM extends IServiceContracts = {},
  const EXTERNAL extends IServiceContracts = {},
  const ACTORS extends Readonly<Record<string, IAnyServiceActorRelease>> = {},
  const VERSION extends number = number,
  const CONTRACTS extends IServiceContracts = {},
  const EXTENSIONS extends Readonly<Record<string, IServiceContractExtension>> =
    {},
  const API extends IReleaseApi<NoInfer<MODELS>> = {},
  const LAYER extends IOwnerReleaseLayer = IOwnerReleaseLayer,
>(
  props: {
    definition: Readonly<{ name: NAME }>;
    branchFrom?: never;
    rebuildFrom?: never;
    layer?: LAYER;
    version: VERSION;
    aggregateApiGrants?: readonly IAggregateApiGrant[];
    api?: IReleaseApiDefinition<MODELS, API>;
    contracts?: CONTRACTS;
    models: MODELS & IAssertValidModels<NoInfer<MODELS>>;
    system?: SYSTEM & IUnscheduledGrants<NoInfer<SYSTEM>>;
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
    | IOwnerContractRequirements<NoInfer<SYSTEM>>
    | IOwnerContractRequirements<NoInfer<EXTERNAL>>
    | IOwnerContractRequirements<NoInfer<CONTRACTS>>
    | IOwnerActorRequirements<NoInfer<ACTORS>>
  >,
): IServiceRelease<
  NAME,
  MODELS,
  IGrantedContracts<
    SYSTEM | EXTERNAL | ACTORS[keyof ACTORS]['contracts'] | CONTRACTS
  >,
  ACTORS,
  VERSION,
  SYSTEM,
  EXTERNAL,
  { readonly branchFrom?: never; readonly rebuildFrom?: never },
  API,
  LAYER,
  EXTENSIONS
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

export function upgradeService<
  const VERSION extends number,
  const BRANCH extends IAnyServiceRelease = never,
  const REBUILD extends IAnyServiceRelease = never,
  const MODELS extends IPatch<IAnyModels> = {},
  const ACTORS extends IActorChanges<IAnyServiceRelease['actors'][string]> = {},
  const SYSTEM extends IPatch<IServiceContracts> = {},
  const EXTERNAL extends IPatch<IServiceContracts> = {},
  const CONTRACTS extends IPatch<IServiceContracts> = {},
  const EXTENSIONS extends IPatch<IAnyServiceRelease['extensions']> = {},
  const API extends IPatch<IReleaseApi> = {},
  FROM extends IAnyServiceRelease = BRANCH | REBUILD,
  NEXT_ACTORS extends IAnyServiceRelease['actors'] = IAdoptedActors<
    FROM,
    ACTORS
  >,
  NEXT_MODELS extends IAnyModels = IReleaseModels<FROM, NEXT_ACTORS, MODELS>,
  NEXT_SYSTEM extends IServiceContracts = IPatched<FROM['system'], SYSTEM>,
  NEXT_EXTERNAL extends IServiceContracts = IPatched<
    FROM['external'],
    EXTERNAL
  >,
  NEXT_CONTRACTS extends IServiceContracts = IReleaseContracts<
    FROM,
    NEXT_ACTORS,
    NEXT_SYSTEM,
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
    actors?: ACTORS & IExistingRemovals<FROM['actors'], ACTORS>;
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
): IServiceRelease<
  FROM['name'],
  NEXT_MODELS,
  NEXT_CONTRACTS,
  NEXT_ACTORS,
  VERSION,
  NEXT_SYSTEM,
  NEXT_EXTERNAL,
  [REBUILD] extends [never]
    ? { readonly branchFrom: FROM; readonly rebuildFrom?: never }
    : { readonly rebuildFrom: FROM; readonly branchFrom?: never },
  IPatched<FROM['api'], API>,
  LAYER,
  NEXT_EXTENSIONS
>;
export function upgradeService(
  props: IPredecessor<IAnyServiceRelease>,
): unknown {
  const from = Schema.decodeUnknownSync(ServiceReleaseSchema)(
    predecessor(props),
  );
  const { branchFrom, rebuildFrom, ...changes } = props;
  const inherited = upgradeRelease(from, changes, ServiceActorReleaseSchema);
  return constructService(from.definition, {
    ...inherited,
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
    system = {},
    external = {},
    extensions = {},
    actors = {},
    contracts: declaredContracts = {},
  } = decodedProps;
  const { name } = definition;
  assertValidModels({ models, context: `Service ${name}@${version}` });
  const contracts = assembleOwnerContracts({
    actors,
    declaredContracts,
    system,
    external,
  });
  validateContractExtensions(extensions, contracts, models);
  const systemGrants: IServiceContracts = Object.assign(
    Object.create(null),
    system,
  );
  const externalGrants: IServiceContracts = Object.assign(
    Object.create(null),
    external,
  );
  const fields = {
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
    models: { ...models },
    contracts,
    system: systemGrants,
    external: externalGrants,
  };
  validateReleaseContinuations(fields, declaredContracts);
  return Object.assign(new ServiceRelease(), fields);
}
