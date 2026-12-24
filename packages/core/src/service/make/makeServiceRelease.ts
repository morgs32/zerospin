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
  ReleaseApiSchema,
  type IReleaseApi,
  type IReleaseApiDefinition,
} from '../../declaration/releaseApi.ts';
import '@zerospin/server-only';

import { validateContractExtensions } from '../../declaration/validateContractExtensions.ts';
import { validateReleaseContinuations } from '../../declaration/validateReleaseContinuations.ts';
import { VersionSchema } from '../../declaration/VersionSchema.ts';
import {
  OwnerReleaseLayerSchema,
  type IOwnerActorRequirements,
  type IOwnerContractRequirements,
  type IOwnerOperationRequirements,
  type IOwnerReleaseLayerProps,
  type IRequiredOwnerServices,
} from '../../execution/ownerReleaseLayer.ts';
import { assertValidModels } from '../../models/assertValidModels.ts';
import { Model } from '../../models/defineModel.ts';
import { isModel } from '../../models/make/makeModelVersion.ts';
import type {
  IAnyModels,
  IAssertValidModels,
  IModel,
} from '../../models/types.ts';
import { ServiceActorReleaseSchema } from '../../serviceActor/make/makeServiceActorRelease.ts';
import type { IAnyServiceActorRelease } from '../../serviceActor/types.ts';
import {
  AggregateApiGrantSchema,
  type IAggregateApiGrant,
} from '../../system/aggregateApiGrants.ts';
import type {
  IAnyServiceRelease,
  IServiceRelease,
  IServiceReleaseHistory,
  IServiceReleaseIdentity,
} from '../types.ts';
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
export function makeServiceRelease<
  const NAME extends string,
  const MODELS extends IAnyModels,
  const SYSTEM extends IServiceContracts = {},
  const EXTERNAL extends IServiceContracts = {},
  const ACTORS extends Readonly<Record<string, IAnyServiceActorRelease>> = {},
  const VERSION extends number = number,
  const CONTRACTS extends IServiceContracts = {},
  const EXTENSIONS extends Readonly<Record<string, IServiceContractExtension>> =
    {},
  const BRANCH extends IAnyServiceRelease &
    IServiceReleaseIdentity<NoInfer<NAME>> = never,
  const API extends IReleaseApi<NoInfer<MODELS>> = {},
  const REBUILD extends IAnyServiceRelease &
    IServiceReleaseIdentity<NoInfer<NAME>> = never,
>(
  definition: Readonly<{
    name: NAME;
  }>,
  props: {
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
  } & IServiceReleaseHistory<BRANCH, REBUILD> &
    IOwnerReleaseLayerProps<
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
  IServiceReleaseHistory<NoInfer<BRANCH>, NoInfer<REBUILD>>,
  API
>;
export function makeServiceRelease(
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
