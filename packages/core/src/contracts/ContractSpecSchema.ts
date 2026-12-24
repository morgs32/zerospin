import { encodedShapeSchema, encodeShape } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';
import { isEqual, mapValues } from 'es-toolkit';

import { VersionSchema } from '../declaration/VersionSchema.ts';
import { ModelIdentitySchema } from '../models/defineModel.ts';

import { agentContractPayload } from './agentContract.ts';
import { ContractOperationsSchema } from './ContractOperationsSchema.ts';

// Effect documents expose unknown keyword values; receivers still require JSON.
const jsonSchema = Schema.Unknown.check(
  Schema.makeFilter(Schema.is(Schema.Json)),
);

/** Complete portable facts owned by one contract version, without runtime lineage. */
export const ContractSpecSchema = Schema.Struct({
  commandName: Schema.NonEmptyString,
  version: VersionSchema,
  agentResource: Schema.optionalKey(ModelIdentitySchema),
  payloadShape: encodedShapeSchema,
  protectedKeys: Schema.optionalKey(
    Schema.NonEmptyArray(Schema.NonEmptyString),
  ),
  claimsJsonSchema: jsonSchema,
  failureJsonSchema: jsonSchema,
  resultJsonSchema: jsonSchema,
  models: Schema.Record(
    Schema.String,
    Schema.Struct({
      abbreviation: Schema.NonEmptyString,
      fields: encodedShapeSchema,
    }),
  ),
  operations: ContractOperationsSchema,
  operationsJsonSchema: jsonSchema,
  external: Schema.optionalKey(
    Schema.Struct({
      serviceApis: Schema.optionalKey(
        Schema.Record(
          Schema.NonEmptyString,
          Schema.Struct({
            serviceName: Schema.NonEmptyString,
            serviceVersion: VersionSchema,
            methods: Schema.Array(Schema.NonEmptyString),
          }),
        ),
      ),
      responseJsonSchema: jsonSchema,
      onSuccess: Schema.Struct({
        commandName: Schema.NonEmptyString,
        version: VersionSchema,
      }),
      onFailure: Schema.Struct({
        commandName: Schema.NonEmptyString,
        version: VersionSchema,
      }),
    }),
  ),
});

export function checkContractLineage(
  versions: Readonly<Record<string, typeof ContractSpecSchema.Type>>,
) {
  const resource = Object.values(versions)[0]?.agentResource;
  const payload =
    resource === undefined
      ? undefined
      : encodeShape(agentContractPayload(resource));
  let failure: string | undefined;
  mapValues(versions, contract => {
    const keys = contract.protectedKeys;
    if (
      keys &&
      (new Set(keys).size !== keys.length ||
        keys.some(key => {
          const field = contract.payloadShape[key];
          return !field || field.nullable || 'defaultValue' in field;
        }))
    ) {
      failure ??=
        'Protected fields must be distinct required payload fields without defaults';
    }
    if (!isEqual(contract.agentResource, resource)) {
      failure ??= `Changing the Agent-only status or resource of ${contract.commandName} requires a new contract name`;
    } else if (
      payload !== undefined &&
      (contract.external !== undefined ||
        contract.claimsJsonSchema !== null ||
        !isEqual(contract.payloadShape, payload))
    ) {
      failure ??= `Agent-only contract ${contract.commandName} must be claims-free and use the scheduled payload`;
    }
  });
  return failure ?? true;
}

export const ContractExtensionsSpecSchema = Schema.Record(
  Schema.String,
  Schema.Struct({
    sourceVersion: VersionSchema,
    models: ContractSpecSchema.fields.models,
    operations: ContractOperationsSchema,
  }),
);
