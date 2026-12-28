import type * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { mapValues, omit } from 'es-toolkit';

import {
  AggregateActorReleaseSchema,
  constructAggregateActor,
} from '../../actor/constructActor.ts';
import { assertSameCoreInstance } from '../../assertSameCoreInstance.ts';
import { defineAggregateContract } from '../../contracts/defineAggregateContract.ts';
import '@zerospin/server-only';

import { isAggregateContract } from '../../contracts/make/constructContractRelease.ts';
import {
  isAggregateContractExtension,
  type IAggregateContractExtension,
} from '../../contracts/makeAggregateContractExtension.ts';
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
import {
  groupSelectionImports,
  selectionActorProps,
} from '../../models/groupSelectionImports.ts';
import { getServiceSelectionImport } from '../../models/importServiceSelection.ts';
import { isModel } from '../../models/make/makeModel.ts';
import { makeSelectionContract } from '../../models/makeSelectionContract.ts';
import {
  assertNoSelectionWrites,
  isSelectionImport,
} from '../../models/makeSelectionImport.ts';
import { isSelectionCommand } from '../../models/selectionInput.ts';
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

// Patch authored declarations independently of the generated import grants.
const declarations = new WeakMap<
  AggregateRelease,
  {
    models: IAnyModels;
    imports: IAnyModels;
    actors: IAnyAggregateRelease['actors'];
  }
>();

const CanonicalModelSchema = Schema.declare((input: unknown): input is IModel =>
  isModel(input),
);
const CanonicalContractSchema = Schema.declare(
  (input: unknown): input is IAggregateContracts[string] =>
    isAggregateContract(input),
);

type ISelectionModels = Readonly<
  Record<string, IModel & { readonly operations: never }>
>;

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
  imports: Schema.optionalKey(
    Schema.Record(Schema.String, CanonicalModelSchema),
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
  const IMPORTS extends ISelectionModels = {},
  const API extends IReleaseApi<NoInfer<MODELS & IMPORTS>> = {},
  const LAYER extends IOwnerReleaseLayer = IOwnerReleaseLayer,
>(
  props: {
    definition: Readonly<{ name: NAME }>;
    layer?: LAYER;
    branchFrom?: never;
    rebuildFrom?: never;
    version: VERSION;
    aggregateApiGrants?: readonly IAggregateApiGrant[];
    api?: IReleaseApiDefinition<MODELS & IMPORTS, API>;
    contracts?: CONTRACTS;
    models?: MODELS & IAssertValidModels<NoInfer<MODELS>>;
    imports?: IMPORTS & IAssertValidModels<NoInfer<IMPORTS>>;
    external?: EXTERNAL & IUnscheduledGrants<NoInfer<EXTERNAL>>;
    extensions?: EXTENSIONS & {
      [K in keyof EXTENSIONS]: { source: { commandName: K } };
    };
    actors: ACTORS & {
      [K in keyof ACTORS]: {
        name: K;
        capturedSelections: {
          [M in keyof ACTORS[K]['capturedSelections']]: {
            model: M extends keyof (MODELS & IMPORTS)
              ? (MODELS & IMPORTS)[M]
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
  MODELS & IMPORTS,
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

export function upgradeAggregate<
  const VERSION extends number,
  const BRANCH extends IAnyAggregateRelease = never,
  const REBUILD extends IAnyAggregateRelease = never,
  const MODELS extends IPatch<IAnyModels> = {},
  const IMPORTS extends IPatch<ISelectionModels> = {},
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
  NEXT_MODELS extends IAnyModels = IPatched<
    IReleaseModels<FROM, NEXT_ACTORS, MODELS>,
    IMPORTS
  >,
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
    imports?: IMPORTS & IExistingRemovals<FROM['models'], IMPORTS>;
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
  NEXT_EXTENSIONS
>;
export function upgradeAggregate(
  props: IPredecessor<IAnyAggregateRelease> & { imports?: unknown },
): unknown {
  const from = Schema.decodeUnknownSync(AggregateReleaseSchema)(
    predecessor(props),
  );
  const { branchFrom, rebuildFrom, imports: patch, ...changes } = props;
  const declaration = declarations.get(from);
  const imports = patchRecord(
    declaration?.imports ?? {},
    Schema.decodeUnknownSync(
      Schema.Record(Schema.String, Schema.NullOr(CanonicalModelSchema)),
    )(patch ?? {}),
  );
  const inherited = upgradeRelease(
    declaration
      ? {
          ...from,
          ...declaration,
          contracts: omit(
            from.contracts,
            Object.keys(from.contracts).filter(name =>
              isSelectionCommand(declaration.imports, name),
            ),
          ),
        }
      : from,
    changes,
    AggregateActorReleaseSchema,
  );
  // An Actor's query database may also reference an imported model.
  mapValues(imports, (model, name) => {
    if (inherited.models[name] === model) delete inherited.models[name];
  });
  return constructAggregate(from.definition, {
    ...inherited,
    imports,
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
    imports = {},
    contracts: declaredContracts = {},
    external = {},
    extensions = {},
  } = decodedRelease;
  const models = { ...owned, ...imports };
  mapValues(owned, (model, key) => {
    if (isSelectionImport(model)) {
      throw new Error(
        `An Aggregate cannot own imported selection ${key}. Declare it in Aggregate imports`,
      );
    }
  });
  mapValues(imports, (model, key) => {
    if (!getServiceSelectionImport(model) || key !== model.modelName) {
      throw new Error(
        `Aggregate import ${key} must name its imported Service selection`,
      );
    }
    if (Object.hasOwn(owned, key)) {
      throw new Error(`Aggregate import ${key} conflicts with an owned model`);
    }
  });
  assertValidModels({ models, context: `Aggregate ${name}@${version}` });
  const declared = assembleOwnerContracts({
    actors: declaredActors,
    declaredContracts,
    external,
  });
  assertNoSelectionWrites({ imports, contracts: declared, extensions });
  const previous = branchFrom ?? rebuildFrom;
  const system = declaredActors.system;
  const groups = groupSelectionImports({
    imports,
    system,
    contracts: declared,
    extensions,
    getSource: getServiceSelectionImport,
  });
  const generated = mapValues(groups, (selection, command) => {
    const inherited =
      previous &&
      Object.values(selection).every(
        ({ model }) => previous.models[model.modelName] === model,
      )
        ? previous.actors.system?.contracts[command]
        : undefined;
    return (
      inherited ??
      makeSelectionContract({
        definition: defineAggregateContract(command),
        selection,
        // Each Aggregate has its own tables, so the Service row ID is already unique.
        address: (_model, resourceId) => ({ resourceId, fields: {} }),
      })
    );
  });
  const actors = { ...declaredActors };
  if (Object.keys(imports).length) {
    const original = previous && declarations.get(previous);
    const inherited =
      original &&
      original.actors.system === system &&
      Object.keys(original.imports).length === Object.keys(imports).length &&
      Object.values(imports).every(
        model => original.imports[model.modelName] === model,
      )
        ? previous?.actors.system
        : undefined;
    actors.system =
      inherited ??
      Schema.decodeUnknownSync(AggregateActorReleaseSchema)(
        constructAggregateActor(
          'system',
          selectionActorProps({ system, version, imports, generated }),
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
  if (Object.keys(imports).length) {
    declarations.set(aggregateRelease, {
      models: owned,
      imports,
      actors: declaredActors,
    });
  }
  return aggregateRelease;
}
