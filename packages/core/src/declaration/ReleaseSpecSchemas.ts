import { encodedShapeSchema } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';
import { isEqual, mapValues, pick } from 'es-toolkit';

import { AccessDeclarationSchema } from '../actor/ActorAccessSchema.ts';
import { isBackgroundActor } from '../actor/isSubscriptionActor.ts';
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
import { isSelectionCommand } from '../models/selectionInput.ts';
import { ServiceSpecSchema } from '../service/ServiceSpecSchema.ts';

import { AuthoredNameSchema } from './AuthoredNameSchema.ts';
import { checkSubscriptionGrants } from './checkSubscriptionGrants.ts';
import { matchesContinuationInput } from './matchesContinuationInput.ts';
import { matchesOperationPayload } from './matchesOperationPayload.ts';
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
  deprecated: Schema.Struct({
    contracts: Schema.Record(Schema.String, VersionSchema),
  }),
  models: Schema.Record(Schema.String, VersionSchema),
  guards: Schema.Array(Schema.String),
  identityBindings: Schema.optionalKey(IdentityBindingsSchema),
  name: Schema.String,
  subscribable: Schema.optionalKey(Schema.Literal(true)),
  version: VersionSchema,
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
  session: Schema.optionalKey(Schema.Struct({ initialize: Schema.Boolean })),
  selections: Schema.Record(
    Schema.String,
    Schema.Struct({
      modelName: Schema.String,
      definition: SelectionDefinitionSchema,
    }),
  ),
});
export type IActorSpec = typeof ActorSpecSchema.Type;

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

/** Both registration and an independently deployed release must prove the same Actor facts. */
export function checkActorSpec(
  actor: IActorSpec,
  contracts: Readonly<
    Record<string, Readonly<Record<number, typeof ContractSpecSchema.Type>>>
  >,
  models: Readonly<
    Record<string, Readonly<Record<number, typeof ModelSpecSchema.Type>>>
  >,
  addressFields: readonly string[],
) {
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
  const all = { ...actor.contracts, ...actor.deprecated.contracts };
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
      Object.hasOwn(actor.deprecated.contracts, name),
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
      contract.external ||
      contract.continues ||
      contract.agentResource
    ) {
      return 'Invalid Actor contract version';
    }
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
  if (background) return true;
  if (actor.name === 'system') {
    return actor.authentication ||
      actor.session ||
      actor.accessSchema !== undefined ||
      actor.authorize ||
      actor.identityBindings
      ? 'System Actor cannot declare authentication, authorization or a Session'
      : true;
  }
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
    const version = all[name];
    if (version === undefined) return 'Missing Actor grant version';
    const contract = contracts[name]?.[version];
    const keys = contract?.protectedKeys;
    const grant = grants?.[name];
    if (!keys && !grant) continue;
    if (
      !keys ||
      !contract ||
      !grant ||
      grant.contractVersion !== version ||
      !isEqual(Object.keys(grant.identityBindings).sort(), keys)
    ) {
      return 'Identity bindings must match the protected contract version and keys';
    }
    for (const key of keys) {
      const source = grant.identityBindings[key];
      const field = contract.payloadShape[key];
      if (!field || !source || !isEqual(identity?.[source], field)) {
        return 'Protected field must match its required identity source';
      }
    }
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
      isSelectionCommand(name)
    ) {
      failure ??=
        'Trusted contract grant requires an ordinary invocation contract';
    }
  });
  return failure ?? true;
}

/** Resolve the executable declarations shared by a SystemSpec and an independent ReleaseSpec. */
export function checkReleaseOperations(
  release: typeof AggregateSpecSchema.Type | typeof ServiceSpecSchema.Type,
  contracts: Readonly<
    Record<string, Readonly<Record<number, typeof ContractSpecSchema.Type>>>
  >,
  externalFamily: 'aggregate' | 'service',
) {
  let failure: string | undefined;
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
    checkOperations(contract);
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
        Object.keys(actor.contracts).some(
          name => release.contracts[name] !== actor.contracts[name],
        ) ||
        Object.keys(actor.deprecated.contracts).some(
          name => release.contracts[name] !== actor.deprecated.contracts[name],
        ) ||
        Object.keys(actor.models).some(
          name => release.models[name] !== actor.models[name],
        )
      ) {
        return 'Actor must match its release and contract versions';
      }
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
      'aggregate' in spec ? 'aggregate' : 'service',
    ),
  ),
  Schema.makeFilter(spec =>
    checkTrustedContractGrants(
      'aggregate' in spec ? spec.aggregate : spec.service,
      spec.contracts,
    ),
  ),
);
