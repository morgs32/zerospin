import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import { AggregateSpecSchema } from '../aggregate/AggregateSpecSchema.ts';
import { CommandOperationSpecSchema } from '../contracts/ContractOperationsSchema.ts';
import {
  checkContractLineage,
  ContractSpecSchema,
} from '../contracts/ContractSpecSchema.ts';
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
  name: Schema.String,
  version: VersionSchema,
  authentication: Schema.Struct({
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
  Schema.makeFilter(spec =>
    checkExtensionSources(
      'aggregate' in spec ? spec.aggregate : spec.service,
      spec.contracts,
    ),
  ),
);
