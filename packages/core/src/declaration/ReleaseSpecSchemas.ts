import {
  encodedShapeSchema,
  makeShapeCodecs,
  PrimitiveKind,
  type IEncodedShape,
} from '@zerospin/shapes';
import * as Schema from 'effect/Schema';
import { isEqual, mapValues, pick } from 'es-toolkit';

import { AccessDeclarationSchema } from '../actor/ActorAccessSchema.ts';
import { isBackgroundActor } from '../actor/isSubscriptionActor.ts';
import { matchesMembershipIdentity } from '../actor/matchesMembershipIdentity.ts';
import { AggregateSpecSchema } from '../aggregate/AggregateSpecSchema.ts';
import type { IContinuationReference } from '../contracts/ContractOperationsSchema.ts';
import {
  checkContractLineage,
  ContractSpecSchema,
} from '../contracts/ContractSpecSchema.ts';
import { normalizeReadField } from '../contracts/readProjection.ts';
import { isSelectionField } from '../identity/actorClaimsSchema.ts';
import { IdentityBindingsSchema } from '../identity/IdentityBindingsSchema.ts';
import { ModelSpecSchema } from '../models/ModelSpecSchema.ts';
import { SelectionDefinitionSchema } from '../models/SelectionDefinitionSchema.ts';
import { isPrivateSubscriptionCommandName } from '../models/selectionInput.ts';
import { ServiceSpecSchema } from '../service/ServiceSpecSchema.ts';

import { AuthoredNameSchema } from './AuthoredNameSchema.ts';
import { checkSubscriptionGrants } from './checkSubscriptionGrants.ts';
import { matchesContinuationInput } from './matchesContinuationInput.ts';
import { matchesOperationPayload } from './matchesOperationPayload.ts';
import { isTrustedCommandName } from './trustedCommandName.ts';
import { VersionSchema } from './VersionSchema.ts';

const jsonSchema = Schema.Unknown.check(
  Schema.makeFilter(Schema.is(Schema.Json)),
);

export const ActorSpecSchema = Schema.Struct({
  accessSchema: Schema.optionalKey(AccessDeclarationSchema),
  authorize: Schema.optionalKey(
    Schema.Struct({
      aggregateApis: Schema.Record(
        Schema.String,
        Schema.Struct({
          aggregateName: AuthoredNameSchema,
          aggregateVersion: VersionSchema,
        }),
      ).check(Schema.isPropertyNames(Schema.NonEmptyString)),
    }),
  ),
  contracts: Schema.Record(Schema.String, VersionSchema),
  historicalContracts: Schema.Record(Schema.String, VersionSchema),
  models: Schema.Record(Schema.String, VersionSchema),
  ownedModels: Schema.optionalKey(
    Schema.Record(Schema.String, ModelSpecSchema),
  ),
  scheduledContracts: Schema.optionalKey(
    Schema.Record(Schema.String, VersionSchema),
  ),
  onEvaluatedCommand: Schema.optionalKey(Schema.Literal(true)),
  guards: Schema.Array(Schema.String),
  identityBindings: Schema.optionalKey(IdentityBindingsSchema),
  name: Schema.String,
  subscribable: Schema.optionalKey(Schema.Literal(true)),
  version: VersionSchema,
  membership: Schema.optionalKey(Schema.NonEmptyString),
  ownerWide: Schema.optionalKey(
    Schema.Struct({
      identityShape: encodedShapeSchema.check(Schema.isMinProperties(1)),
      identity: Schema.JsonObject.check(Schema.isMinProperties(1)),
    }),
  ),
  authentication: Schema.optionalKey(
    Schema.Struct({
      identity: encodedShapeSchema.check(Schema.isMinProperties(1)),
      credentialsJsonSchema: jsonSchema,
      claimsJsonSchema: jsonSchema,
    }),
  ),
  exposedModels: Schema.optionalKey(
    Schema.Record(Schema.String, ModelSpecSchema),
  ),
  session: Schema.optionalKey(
    Schema.Struct({
      initialize: Schema.optionalKey(
        Schema.Struct({
          commandName: Schema.NonEmptyString,
          contractVersion: VersionSchema,
        }),
      ),
    }),
  ),
  selections: Schema.Record(
    Schema.String,
    Schema.Struct({
      modelName: Schema.String,
      definition: SelectionDefinitionSchema,
    }),
  ),
});
export type IActorSpec = typeof ActorSpecSchema.Type;

type IOwnerSpec =
  | typeof AggregateSpecSchema.Type
  | typeof ServiceSpecSchema.Type;
type IContractVersions = Readonly<
  Record<string, Readonly<Record<number, typeof ContractSpecSchema.Type>>>
>;

export const AgentReleaseSpecFields = {
  name: AuthoredNameSchema,
  agentVersion: VersionSchema,
  ownerReleaseVersion: VersionSchema,
  commandSchedules: Schema.Record(
    Schema.NonEmptyString,
    Schema.Struct({
      contractVersion: VersionSchema,
      modelName: Schema.NonEmptyString,
      modelVersion: VersionSchema,
      fields: Schema.Array(Schema.NonEmptyString),
    }),
  ).check(
    Schema.makeFilter(
      schedules =>
        Object.keys(schedules).length > 0 ||
        'Agent commandSchedules must not be empty',
    ),
  ),
};

const releaseFacts = {
  contracts: Schema.Record(
    Schema.String,
    Schema.Record(Schema.String, ContractSpecSchema).check(
      Schema.makeFilter(checkContractLineage),
    ),
  ),
  models: Schema.Record(
    Schema.String,
    Schema.Record(Schema.String, ModelSpecSchema),
  ),
};

/** Limited Actor projections retain their canonical identity and selected descriptors. */
function validProjection(
  projection: typeof ModelSpecSchema.Type,
  canonical: typeof ModelSpecSchema.Type | undefined,
) {
  if (
    canonical === undefined ||
    projection.modelName !== canonical.modelName ||
    projection.version !== canonical.version ||
    projection.abbreviation !== canonical.abbreviation
  ) {
    return false;
  }
  const resourceFields = [
    'id',
    'modelName',
    'version',
    'createdAt',
    'updatedAt',
  ];
  return (
    resourceFields.every(field =>
      Object.hasOwn(projection.propertiesShape, field),
    ) &&
    isEqual(
      Object.keys(projection.attributesShape).sort(),
      projection.attributes.toSorted(),
    ) &&
    isEqual(projection.propertiesShape, {
      ...pick(projection.propertiesShape, resourceFields),
      ...projection.attributesShape,
    }) &&
    projection.attributes.every(field =>
      canonical.attributes.includes(field),
    ) &&
    Object.keys(projection.propertiesShape).every(field =>
      isEqual(
        projection.propertiesShape[field],
        canonical.propertiesShape[field],
      ),
    )
  );
}

function validSelectionInputs(
  value: Schema.Json,
  fields: Set<string>,
): boolean {
  if (!value || typeof value !== 'object') return true;
  if (Array.isArray(value) && value[0] === 'text') return true;
  if (Array.isArray(value) && (value[0] === 'array' || value[0] === 'sql')) {
    const items = value[1];
    return (
      Array.isArray(items) &&
      items.every(item => validSelectionInputs(item, fields))
    );
  }
  if (Array.isArray(value) && value[0] === 'identity') {
    return (
      value.length === 2 && typeof value[1] === 'string' && fields.has(value[1])
    );
  }
  return Object.values(value).every(child =>
    validSelectionInputs(child, fields),
  );
}

function matchesOwnerWideIdentity(
  shape: IEncodedShape,
  identity: Schema.JsonObject,
) {
  if (
    Object.values(shape).some(
      field => field.nullable || 'defaultValue' in field,
    )
  )
    return false;
  // Catalog shapes retain the portable scalar descriptors. The authored
  // constructor also checks a JSON field's application-specific schema.
  const portableShape = mapValues(shape, field => {
    if (field.kind === PrimitiveKind.Date) {
      return { kind: field.kind, nullable: field.nullable };
    }
    if (field.kind === PrimitiveKind.Json)
      return { ...field, schema: Schema.Json };
    return field;
  });
  return (
    Schema.decodeUnknownOption(
      makeShapeCodecs(portableShape).portableCompleteCodec,
      {
        onExcessProperty: 'error',
      },
    )(identity)._tag === 'Some'
  );
}

/** Both registration and an independently deployed release must prove the same Actor facts. */
export function checkActorSpec(
  actor: IActorSpec,
  contracts: Readonly<
    Record<string, Readonly<Record<number, typeof ContractSpecSchema.Type>>>
  >,
  ownerModels: Readonly<
    Record<string, Readonly<Record<number, typeof ModelSpecSchema.Type>>>
  >,
  addressFields: readonly string[],
) {
  if (actor.name === 'system') return 'Reserved Actor name system';
  const ownedModels = actor.ownedModels ?? {};
  if (
    (actor.onEvaluatedCommand &&
      (actor.authorize || (!actor.ownerWide && !actor.authentication))) ||
    (!actor.onEvaluatedCommand &&
      (actor.ownedModels || actor.scheduledContracts)) ||
    Object.keys(ownedModels).some(name => {
      const model = ownedModels[name];
      return (
        !model ||
        model.modelName !== name ||
        actor.models[name] !== model.version
      );
    })
  ) {
    return 'Invalid Actor evaluated command declaration';
  }
  const models = {
    ...ownerModels,
    ...mapValues(ownedModels, model => ({ [model.version]: model })),
  };
  const fields = new Set(addressFields);
  const aggregatePublisher =
    actor.subscribable && addressFields.includes('aggregateId');
  const background = isBackgroundActor(actor);
  if (background) fields.add('aggregateId');
  const identity = actor.authentication?.identity;
  if (
    fields.has('aggregateId') &&
    identity &&
    Object.hasOwn(identity, 'aggregateId')
  ) {
    return 'Ambiguous Aggregate identity';
  }
  mapValues(identity ?? {}, (field, name) => {
    if (isSelectionField(field.kind)) {
      fields.add(name);
    }
  });
  const initializer = actor.session?.initialize;
  if (initializer) {
    const { commandName, contractVersion } = initializer;
    const contract = contracts[commandName]?.[contractVersion];
    if (
      !actor.authentication ||
      contract?.commandName !== commandName ||
      contract.version !== contractVersion ||
      isPrivateSubscriptionCommandName(commandName) ||
      contract.external ||
      contract.continues ||
      contract.agentResource
    ) {
      return 'Invalid Session initializer contract';
    }
  }
  const all = {
    ...actor.contracts,
    ...actor.historicalContracts,
    ...(initializer
      ? { [initializer.commandName]: initializer.contractVersion }
      : {}),
  };
  if (
    !background &&
    (actor.subscribable ||
      (actor.exposedModels && !(actor.authentication && actor.session)))
  ) {
    return 'Subscription requires a read-only Actor';
  }
  if (actor.session && !actor.exposedModels) {
    return 'Session requires exposedModels on the Actor';
  }
  if (
    Object.keys(actor.contracts).some(name =>
      Object.hasOwn(actor.historicalContracts, name),
    ) ||
    actor.guards.some(name => !Object.hasOwn(all, name))
  ) {
    return 'Invalid Actor grant or guard';
  }
  for (const name of Object.keys(all)) {
    const version = all[name];
    const contract =
      version === undefined ? undefined : contracts[name]?.[version];
    if (
      !contract ||
      contract.commandName !== name ||
      contract.version !== version ||
      isPrivateSubscriptionCommandName(name) ||
      contract.external ||
      contract.continues ||
      contract.agentResource
    ) {
      return 'Invalid Actor contract version';
    }
    if (Object.hasOwn(actor.contracts, name)) {
      const checked = checkActorContractModels(actor, contract, models);
      if (checked !== true) return checked;
    }
  }
  const exposedModels = actor.exposedModels ?? {};
  for (const name of Object.keys(actor.models)) {
    const version = actor.models[name];
    const model = version === undefined ? undefined : models[name]?.[version];
    if (!model || model.modelName !== name || model.version !== version) {
      return 'Actor model is unavailable';
    }
    const exposed = exposedModels[name];
    if (aggregatePublisher && exposed && !isEqual(exposed, model)) {
      return 'A subscribable Actor must expose the exact Aggregate model';
    }
    if (exposed && !validProjection(exposed, model)) {
      return 'Actor projection must retain its canonical model facts';
    }
    const selection = actor.selections[name];
    if (
      selection &&
      !validSelectionInputs(selection.definition.config, fields)
    ) {
      return 'Undeclared selection identity field';
    }
  }
  if (
    Object.keys(actor.selections).some(
      name =>
        actor.selections[name]?.modelName !== name ||
        !Object.hasOwn(actor.models, name),
    ) ||
    Object.keys(exposedModels).some(
      name => !Object.hasOwn(actor.selections, name),
    )
  ) {
    return 'Invalid Actor selection';
  }
  if (actor.membership) {
    const version = actor.models[actor.membership];
    const model =
      version === undefined ? undefined : models[actor.membership]?.[version];
    if (
      !identity ||
      !model ||
      !matchesMembershipIdentity(identity, model.propertiesShape) ||
      background
    ) {
      return 'Invalid Actor membership declaration';
    }
  }
  if (actor.ownerWide) {
    if (
      actor.authentication ||
      actor.membership ||
      actor.session ||
      actor.authorize ||
      actor.accessSchema ||
      actor.identityBindings ||
      actor.subscribable ||
      actor.exposedModels ||
      Object.keys(all).length ||
      actor.guards.length ||
      Object.keys(actor.selections).length ||
      !matchesOwnerWideIdentity(
        actor.ownerWide.identityShape,
        actor.ownerWide.identity,
      )
    ) {
      return 'Invalid owner-wide Actor declaration';
    }
    return true;
  }
  if (background) return true;
  if (!actor.authentication) return 'Actor requires authentication';

  const grants = actor.identityBindings;
  if (
    !identity ||
    !grants ||
    Object.values(identity ?? {}).some(
      field => field.nullable || 'defaultValue' in field,
    ) ||
    Object.keys(grants ?? {}).some(name => !Object.hasOwn(all, name))
  ) {
    return 'Invalid Actor identity declaration';
  }
  for (const name of Object.keys(all)) {
    if (
      initializer?.commandName !== name &&
      !Object.hasOwn(actor.contracts, name) &&
      !Object.hasOwn(grants, name)
    ) {
      continue;
    }
    const version = all[name];
    const contract =
      version === undefined ? undefined : contracts[name]?.[version];
    if (contract === undefined) return 'Missing Actor grant version';
    const checked = checkActorContractBindings(actor, contract);
    if (checked !== true) return checked;
  }
  return true;
}

function checkActorContractBindings(
  actor: IActorSpec,
  contract: typeof ContractSpecSchema.Type,
) {
  const keys = contract.protectedKeys;
  const grants = actor.identityBindings ?? {};
  const grant = Object.hasOwn(grants, contract.commandName)
    ? grants[contract.commandName]
    : undefined;
  if (keys === undefined && grant === undefined) return true;
  if (
    keys === undefined ||
    grant === undefined ||
    grant.contractVersion !== contract.version ||
    !isEqual(Object.keys(grant.identityBindings).sort(), keys)
  ) {
    return 'Identity bindings must match the protected contract version and keys';
  }
  const identity = actor.authentication?.identity;
  for (const key of keys) {
    const source = grant.identityBindings[key];
    const field = contract.payloadShape[key];
    if (!field || !source || !isEqual(identity?.[source], field)) {
      return 'Protected field must match its required identity source';
    }
  }
  return true;
}

function checkActorContractModels(
  actor: IActorSpec,
  contract: typeof ContractSpecSchema.Type,
  models: Readonly<
    Record<string, Readonly<Record<number, typeof ModelSpecSchema.Type>>>
  >,
) {
  for (const model of [
    ...Object.keys(contract.models),
    ...contract.operations.flatMap(operation =>
      'model' in operation ? [operation.model.modelName] : [],
    ),
  ]) {
    if (!Object.hasOwn(actor.selections, model)) {
      return 'Actor grant requires a selection for every shared model';
    }
  }
  const reads = new Set(Object.keys(contract.models));
  for (const name of reads) {
    const read = contract.models[name];
    const version = actor.models[name];
    const model = version === undefined ? undefined : models[name]?.[version];
    if (!read || !model || model.abbreviation !== read.abbreviation) {
      return 'Actor read model is unavailable';
    }
    for (const field of Object.keys(read.fields)) {
      const descriptor = model.propertiesShape[field];
      if (
        !descriptor ||
        !isEqual(normalizeReadField(descriptor, reads), read.fields[field])
      ) {
        return `Actor read field ${name}.${field} is incompatible`;
      }
    }
  }
  for (const operation of contract.operations) {
    if (
      'model' in operation &&
      actor.models[operation.model.modelName] !== operation.model.version
    ) {
      return 'Actor mutation must match its database';
    }
  }
  return true;
}

/** Only executable ordinary contracts and continuations have published support status. */
export function hasVersionedSupport(
  name: string,
  contract: typeof ContractSpecSchema.Type | undefined,
) {
  return (
    contract !== undefined &&
    !isPrivateSubscriptionCommandName(name) &&
    contract.agentResource === undefined &&
    contract.external === undefined
  );
}

export function checkReleaseContractStatus(
  release: IOwnerSpec,
  contracts: IContractVersions,
) {
  const { deprecatedContracts = [], endSupport = [] } = release;
  if (
    new Set(deprecatedContracts).size !== deprecatedContracts.length ||
    new Set(endSupport).size !== endSupport.length
  ) {
    return 'Contract support declarations must have distinct command names';
  }
  for (const name of deprecatedContracts) {
    const version = release.contracts[name];
    if (
      version === undefined ||
      !hasVersionedSupport(name, contracts[name]?.[version])
    ) {
      return 'Contract deprecation requires a supported command in this release';
    }
  }
  if (
    endSupport.length > 0 &&
    release.branchFrom === undefined &&
    release.rebuildFrom === undefined
  ) {
    return 'Ending contract support requires a predecessor release';
  }
  for (const name of endSupport) {
    if (Object.hasOwn(release.contracts, name)) {
      return 'An ended command cannot remain supported in this release';
    }
  }
  return true;
}

/** A historical Actor grant can use an older implementation in the supported contract lineage. */
export function checkHistoricalActorGrants(
  actor: IActorSpec,
  release: IOwnerSpec,
  contracts: IContractVersions,
  models: Readonly<
    Record<string, Readonly<Record<number, typeof ModelSpecSchema.Type>>>
  >,
) {
  for (const name of Object.keys(actor.historicalContracts)) {
    if (!Object.hasOwn(release.contracts, name)) continue;
    const canonicalVersion = release.contracts[name];
    const canonical =
      canonicalVersion === undefined
        ? undefined
        : contracts[name]?.[canonicalVersion];
    const version = actor.historicalContracts[name];
    const grant =
      version === undefined ? undefined : contracts[name]?.[version];
    if (
      canonical === undefined ||
      !hasVersionedSupport(name, canonical) ||
      canonical.continues !== undefined ||
      grant === undefined ||
      grant.version > canonical.version
    ) {
      return 'Historical Actor grant must be a supported contract version';
    }
    const checked = checkActorContractModels(actor, grant, models);
    if (checked !== true) return checked;
    const bindings = checkActorContractBindings(actor, grant);
    if (bindings !== true) return bindings;
  }
  return true;
}

/** A portable trusted grant selects one exact ordinary executable declaration. */
export function checkTrustedContractGrants(
  release: typeof AggregateSpecSchema.Type | typeof ServiceSpecSchema.Type,
  contracts: Readonly<
    Record<string, Readonly<Record<number, typeof ContractSpecSchema.Type>>>
  >,
) {
  let failure: string | undefined;
  mapValues(release.trustedContracts, (version, name) => {
    const contract = contracts[name]?.[version];
    if (
      release.contracts[name] !== version ||
      contract?.commandName !== name ||
      contract.version !== version
    ) {
      failure ??= 'Trusted contract grant must match its exact release binding';
    } else if (
      contract.external !== undefined ||
      contract.continues !== undefined ||
      contract.agentResource !== undefined ||
      !isTrustedCommandName(name)
    ) {
      failure ??=
        'Trusted contract grant requires an ordinary invocation contract';
    }
  });
  return failure ?? true;
}

/** Only fresh invocation paths can dispatch declared outbound operations. */
export function getFreshOperationContractNames(
  release: IOwnerSpec,
  contracts: IContractVersions,
  actors: readonly IActorSpec[],
) {
  const grants = new Set([
    ...Object.keys(release.trustedContracts),
    ...Object.keys(release.external),
    ...actors.flatMap(actor => [
      ...Object.keys(actor.contracts),
      ...Object.keys(actor.scheduledContracts ?? {}),
      ...(actor.session?.initialize
        ? [actor.session.initialize.commandName]
        : []),
    ]),
  ]);
  return new Set(
    Object.keys(release.contracts).filter(name => {
      const version = release.contracts[name];
      return (
        grants.has(name) ||
        (version !== undefined &&
          contracts[name]?.[version]?.agentResource !== undefined)
      );
    }),
  );
}

/** Resolve the executable declarations shared by a SystemSpec and an independent ReleaseSpec. */
export function checkReleaseOperations(
  release: IOwnerSpec,
  contracts: IContractVersions,
  actors: readonly IActorSpec[],
  externalFamily: 'aggregate' | 'service',
) {
  let failure: string | undefined;
  for (const actor of actors) {
    mapValues(actor.scheduledContracts ?? {}, (version, name) => {
      if (contracts[name]?.[version]?.protectedKeys?.length) {
        failure = 'Scheduled payload cannot require Session bindings';
      }
    });
  }
  if (failure) return failure;
  const fresh = getFreshOperationContractNames(release, contracts, actors);
  const bound = new Set<string>();
  const checkContinuation = (
    reference: IContinuationReference,
    operationName: 'command' | 'external',
    contractName: string,
    contractVersion: number,
    matchesPayload: (payloadJsonSchema: unknown) => boolean,
    responseJsonSchema?: unknown,
  ) => {
    const { commandName, version } = reference;
    const contract = contracts[commandName]?.[version];
    const source = contract?.continues;
    if (
      release.contracts[commandName] !== version ||
      contract?.commandName !== commandName ||
      contract.version !== version ||
      source?.operationName !== operationName ||
      source.contractName !== contractName ||
      source.contractVersion !== contractVersion ||
      !matchesPayload(source.payloadJsonSchema) ||
      !matchesContinuationInput(source, responseJsonSchema)
    ) {
      failure ??=
        'Operation continuation must match its exact source and release inventory';
    } else if (bound.has(commandName)) {
      failure ??= `A duplicate continuation binding for ${commandName} is forbidden`;
    }
    bound.add(commandName);
  };
  const checkOperations = (
    declaration: Pick<
      typeof ContractSpecSchema.Type,
      'operations' | 'commandOperations'
    >,
  ) => {
    for (const operation of declaration.operations) {
      if (operation.operationName !== 'external') continue;
      const { contractName, contractVersion } = operation;
      const request = contracts[contractName]?.[contractVersion];
      if (
        operation.family !== externalFamily ||
        release.external[contractName] !== contractVersion ||
        release.contracts[contractName] !== contractVersion ||
        !request?.external
      ) {
        failure ??= 'External operation must match the owner external grant';
      } else if (
        !matchesOperationPayload(
          request.payloadShape,
          operation.payloadJsonSchema,
        )
      ) {
        failure ??=
          'External operation payload must match its exact registered request';
      }
    }
    mapValues(declaration.commandOperations, operation => {
      if (operation.continuation) {
        checkContinuation(
          operation.continuation,
          'command',
          operation.contractName,
          operation.contractVersion,
          payload => isEqual(operation.payloadJsonSchema, payload),
        );
      }
    });
  };
  mapValues(release.extensions ?? {}, (extension, commandName) => {
    const { sourceVersion } = extension;
    const source = contracts[commandName]?.[sourceVersion];
    if (
      release.contracts[commandName] !== sourceVersion ||
      source?.commandName !== commandName ||
      source.version !== sourceVersion ||
      source.external !== undefined ||
      source.agentResource !== undefined
    ) {
      failure ??=
        'Extension source must match an exact ordinary contract in its owner release';
    } else if (source.continues !== undefined) {
      failure ??= 'A continuation cannot have a contract extension';
    }
    checkOperations(extension);
  });
  let missingContract = false;
  mapValues(release.contracts, (version, commandName) => {
    const contract = contracts[commandName]?.[version];
    if (contract?.commandName !== commandName || contract.version !== version) {
      missingContract = true;
      return;
    }
    if (fresh.has(commandName)) checkOperations(contract);
    if (contract.continues && Object.hasOwn(release.external, commandName)) {
      failure ??= 'A continuation cannot have an external grant';
    }
    if (contract.external?.continuation) {
      checkContinuation(
        contract.external.continuation,
        'external',
        commandName,
        version,
        payload => matchesOperationPayload(contract.payloadShape, payload),
        contract.external.responseJsonSchema,
      );
    }
  });
  return (
    failure ??
    (missingContract
      ? 'Release must select its exact contract declaration'
      : true)
  );
}

/** Only the declarations selected by one executable owner release. */
export const ReleaseSpecSchema = Schema.Union([
  Schema.Struct({
    aggregate: AggregateSpecSchema,
    ...releaseFacts,
    actors: Schema.Record(Schema.String, ActorSpecSchema),
  }),
  Schema.Struct({
    service: ServiceSpecSchema,
    ...releaseFacts,
    actors: Schema.Record(Schema.String, ActorSpecSchema),
  }),
]).check(
  Schema.makeFilter(spec => {
    const release = 'aggregate' in spec ? spec.aggregate : spec.service;
    const reserved = Object.keys(spec.contracts).find(
      isPrivateSubscriptionCommandName,
    );
    if (reserved !== undefined) {
      return `Subscription reserves command ${reserved}`;
    }
    if (
      Object.keys(release.actors).length !== Object.keys(spec.actors).length
    ) {
      return 'Missing Actor declaration';
    }
    for (const name of Object.keys(spec.actors)) {
      const actor = spec.actors[name];
      if (!actor || actor.name !== name) {
        return 'Actor name must match the registry';
      }
      if (
        release.actors[actor.name] !== actor.version ||
        (actor.session?.initialize !== undefined &&
          release.contracts[actor.session.initialize.commandName] !==
            actor.session.initialize.contractVersion) ||
        Object.keys(actor.scheduledContracts ?? {}).some(
          name => release.contracts[name] !== actor.scheduledContracts?.[name],
        ) ||
        Object.keys(actor.contracts).some(
          name => release.contracts[name] !== actor.contracts[name],
        ) ||
        Object.keys(actor.models).some(name =>
          Object.hasOwn(actor.ownedModels ?? {}, name)
            ? Object.hasOwn(release.models, name)
            : release.models[name] !== actor.models[name],
        )
      ) {
        return 'Actor must match its release and contract versions';
      }
      const historical = checkHistoricalActorGrants(
        actor,
        release,
        spec.contracts,
        spec.models,
      );
      if (historical !== true) return historical;
      const valid = checkActorSpec(
        actor,
        spec.contracts,
        spec.models,
        'aggregate' in spec ? ['aggregateId'] : [],
      );
      if (valid !== true) return valid;
    }
    const writers = checkSubscriptionGrants(
      release,
      Object.values(spec.actors),
      spec.contracts,
      spec.models,
    );
    return typeof writers === 'string' ? writers : true;
  }),
  Schema.makeFilter(spec =>
    checkReleaseOperations(
      'aggregate' in spec ? spec.aggregate : spec.service,
      spec.contracts,
      Object.values(spec.actors),
      'aggregate' in spec ? 'aggregate' : 'service',
    ),
  ),
  Schema.makeFilter(spec =>
    checkReleaseContractStatus(
      'aggregate' in spec ? spec.aggregate : spec.service,
      spec.contracts,
    ),
  ),
  Schema.makeFilter(spec =>
    checkTrustedContractGrants(
      'aggregate' in spec ? spec.aggregate : spec.service,
      spec.contracts,
    ),
  ),
);
