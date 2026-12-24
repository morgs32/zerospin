import { encodedShapeSchema } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';
import { isEqual, mapValues } from 'es-toolkit';

import { AggregateSpecSchema } from '../aggregate/AggregateSpecSchema.ts';
import { CommandOperationSpecSchema } from '../contracts/ContractOperationsSchema.ts';
import {
  checkContractLineage,
  ContractSpecSchema,
} from '../contracts/ContractSpecSchema.ts';
import { IdentityBindingsSchema } from '../identity/IdentityBindingsSchema.ts';
import { ModelSpecSchema } from '../models/ModelSpecSchema.ts';
import { SelectionDefinitionSchema } from '../models/SelectionDefinitionSchema.ts';
import { ServiceSpecSchema } from '../service/ServiceSpecSchema.ts';

import { AuthoredNameSchema } from './AuthoredNameSchema.ts';
import { VersionSchema } from './VersionSchema.ts';

const jsonSchema = Schema.Unknown.check(
  Schema.makeFilter(Schema.is(Schema.Json)),
);

export const ActorSpecSchema = Schema.Struct({
  sessionAccess: Schema.optionalKey(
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
  identityBindings: Schema.optionalKey(IdentityBindingsSchema),
  name: Schema.String,
  version: VersionSchema,
  authentication: Schema.Struct({
    identity: Schema.optionalKey(
      encodedShapeSchema.check(Schema.isMinProperties(1)),
    ),
    credentialsJsonSchema: jsonSchema,
    claimsJsonSchema: jsonSchema,
  }),
  exposedModels: Schema.Record(Schema.String, ModelSpecSchema),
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

const commandBindings = Schema.Record(
  Schema.String,
  CommandOperationSpecSchema,
);
const releaseContract = Schema.Struct({
  ...ContractSpecSchema.fields,
  commandOperations: commandBindings,
});
const releaseFacts = {
  contracts: Schema.Record(
    Schema.String,
    Schema.Record(Schema.String, releaseContract).check(
      Schema.makeFilter(checkContractLineage),
    ),
  ),
  models: Schema.Record(
    Schema.String,
    Schema.Record(Schema.String, ModelSpecSchema),
  ),
};

export function checkIdentityBindings(
  actor: IActorSpec,
  contracts: Readonly<
    Record<string, Readonly<Record<number, typeof ContractSpecSchema.Type>>>
  >,
) {
  const identity = actor.authentication.identity;
  const grants = actor.identityBindings;
  if (
    (identity === undefined) !== (grants === undefined) ||
    Object.values(identity ?? {}).some(
      field => field.nullable || 'defaultValue' in field,
    ) ||
    Object.keys(grants ?? {}).some(
      name => !Object.hasOwn(actor.contracts, name),
    )
  ) {
    return 'Invalid Actor identity declaration';
  }
  for (const name of Object.keys(actor.contracts)) {
    const version = actor.contracts[name];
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

/** Both portable inventories must bind extensions to an exact ordinary source. */
export function checkExtensionSources(
  release: typeof AggregateSpecSchema.Type | typeof ServiceSpecSchema.Type,
  contracts: Readonly<
    Record<string, Readonly<Record<number, typeof ContractSpecSchema.Type>>>
  >,
) {
  if (release.extensions === undefined) return true;
  let failure: string | undefined;
  mapValues(release.extensions, ({ sourceVersion }, commandName) => {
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
    }
  });
  return failure ?? true;
}

/** Only the declarations selected by one executable owner release. */
export const ReleaseSpecSchema = Schema.Union([
  Schema.Struct({
    aggregate: AggregateSpecSchema,
    extensionCommandOperations: Schema.Record(Schema.String, commandBindings),
    ...releaseFacts,
    actors: Schema.Record(Schema.String, ActorSpecSchema),
  }),
  Schema.Struct({
    service: ServiceSpecSchema,
    extensionCommandOperations: Schema.optionalKey(
      Schema.Record(Schema.String, commandBindings),
    ),
    ...releaseFacts,
    actors: Schema.Record(Schema.String, ActorSpecSchema),
  }),
]).check(
  Schema.makeFilter(spec => {
    for (const actor of Object.values(spec.actors)) {
      if (actor.authentication.identity) {
        if ('service' in spec) {
          return 'Identity fields require an Aggregate Actor';
        }
        if (
          spec.aggregate.actors[actor.name] !== actor.version ||
          Object.keys(actor.contracts).some(
            name => spec.aggregate.contracts[name] !== actor.contracts[name],
          )
        ) {
          return 'Actor identity must match its release and contract versions';
        }
      }
      const valid = checkIdentityBindings(actor, spec.contracts);
      if (valid !== true) return valid;
    }
    return true;
  }),
  Schema.makeFilter(spec =>
    checkExtensionSources(
      'aggregate' in spec ? spec.aggregate : spec.service,
      spec.contracts,
    ),
  ),
);
