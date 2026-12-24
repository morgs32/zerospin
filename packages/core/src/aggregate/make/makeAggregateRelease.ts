import type * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import { AggregateActorReleaseSchema } from '../../aggregateActor/make/makeAggregateActorRelease/makeAggregateActorRelease.ts';
import { assertSameCoreInstance } from '../../assertSameCoreInstance.ts';
import { isAggregateContract } from '../../contracts/make/constructContractRelease.ts';
import '@zerospin/server-only';

import {
  isAggregateContractExtension,
  type IAggregateContractExtension,
} from '../../contracts/makeAggregateContractExtension.ts';
import {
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
  ReleaseApiSchema,
  type IReleaseApi,
  type IReleaseApiDefinition,
} from '../../declaration/releaseApi.ts';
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
import {
  AggregateApiGrantSchema,
  type IAggregateApiGrant,
} from '../../system/aggregateApiGrants.ts';
import {
  AggregateRelease,
  AggregateReleaseSchema,
} from '../AggregateReleaseSchema.ts';
import type {
  IAggregateRelease,
  IAggregateReleaseHistory,
  IAggregateReleaseIdentity,
  IAnyAggregateRelease,
} from '../types.ts';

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

export function makeAggregateRelease<
  const NAME extends string,
  const MODELS extends IAnyModels = {},
  const SYSTEM extends IAggregateContracts = {},
  const EXTERNAL extends IAggregateContracts = {},
  const ACTORS extends IAnyAggregateRelease['actors'] = {},
  const VERSION extends number = number,
  GUARD_REQUIREMENTS = never,
  const CONTRACTS extends IAggregateContracts = {},
  const EXTENSIONS extends Readonly<
    Record<string, IAggregateContractExtension>
  > = {},
  const BRANCH extends IAnyAggregateRelease &
    IAggregateReleaseIdentity<NoInfer<NAME>> = never,
  const API extends IReleaseApi<NoInfer<MODELS>> = {},
  const REBUILD extends IAnyAggregateRelease &
    IAggregateReleaseIdentity<NoInfer<NAME>> = never,
>(
  identity: Readonly<{ name: NAME }>,
  props: {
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
    guards?: {
      readonly [K in keyof NoInfer<ACTORS>]?: IOwnerGuards<
        NoInfer<ACTORS[K]['contracts']>,
        NoInfer<MODELS>,
        NoInfer<ACTORS[K]['claimsSchema']['Type']>,
        'aggregate',
        GUARD_REQUIREMENTS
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
  } & IAggregateReleaseHistory<BRANCH, REBUILD> &
    IOwnerReleaseLayerProps<
      | IRequiredOwnerServices<NoInfer<GUARD_REQUIREMENTS>>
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
  GUARD_REQUIREMENTS,
  IGrantedContracts<
    SYSTEM | EXTERNAL | ACTORS[keyof ACTORS]['contracts'] | CONTRACTS
  >,
  SYSTEM,
  EXTERNAL,
  IAggregateReleaseHistory<NoInfer<BRANCH>, NoInfer<REBUILD>>,
  API
>;

export function makeAggregateRelease(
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
