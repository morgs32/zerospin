import { encodeShape } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import { continuationRef } from '../contracts/commandOperation.ts';
import {
  makeContinuationInput,
  type IContinuationSource,
} from '../contracts/continuation.ts';
import { getFailuresCodec } from '../contracts/failures.ts';
import {
  operationPayloadSchema,
  projectOperationsJsonSchema,
  projectOperationSpecs,
} from '../contracts/operationSchema.ts';
import {
  normalizeReadField,
  readProjectionRequirement,
} from '../contracts/readProjection.ts';
import type { IContractRelease, IContractSpec } from '../contracts/types.ts';
import { protectedKeys } from '../identity/makeIdentity.ts';
import { projectSortedRecord } from '../system/project/projectSortedRecord.ts';

function projectContinuation(
  source: IContinuationSource,
): NonNullable<IContractSpec['continues']> {
  const payload = operationPayloadSchema(source.payload);
  return {
    operationName: 'response' in source ? 'external' : 'command',
    contractName: source.commandName,
    contractVersion: source.version,
    payloadJsonSchema: Schema.toJsonSchemaDocument(payload),
    inputJsonSchema: Schema.toJsonSchemaDocument(
      makeContinuationInput(source, payload),
    ),
  };
}

/** Compile portable Contract facts from the native declaration. */
export function makeContractSpec(contract: IContractRelease): IContractSpec {
  const [first, ...rest] = protectedKeys(contract.payload);
  const projectedModels = new Set(Object.keys(contract.models));
  return {
    commandName: contract.commandName,
    version: contract.version,
    payloadShape: encodeShape(contract.payload),
    ...(contract.continues === undefined ||
    contract.continuationCodec === undefined
      ? {}
      : { continues: projectContinuation(contract.continues) }),
    ...(first === undefined
      ? {}
      : { protectedKeys: [first, ...rest] as const }),
    ...(contract.agentResource === undefined
      ? {}
      : { agentResource: { ...contract.agentResource } }),
    ...(contract.external === undefined
      ? {}
      : {
          external: {
            ...(contract.external.serviceApis === undefined
              ? {}
              : {
                  serviceApis: projectSortedRecord(
                    contract.external.serviceApis,
                    ({ release, methods }) => ({
                      serviceName: release.name,
                      serviceVersion: release.version,
                      methods: [...methods].sort(),
                    }),
                  ),
                }),
            responseJsonSchema: Schema.toJsonSchemaDocument(
              contract.external.response,
            ),
            ...continuationRef(contract.external.continuation),
          },
        }),
    resultJsonSchema:
      contract.result === undefined
        ? null
        : Schema.toJsonSchemaDocument(contract.result),
    failureJsonSchema:
      Object.keys(contract.failures).length === 0
        ? null
        : Schema.toJsonSchemaDocument(getFailuresCodec(contract.failures)),
    models: projectSortedRecord(contract.models, projection => {
      const requirement = readProjectionRequirement(projection);
      return {
        abbreviation: requirement.abbreviation,
        fields: mapValues(encodeShape(requirement.shape), field =>
          normalizeReadField(field, projectedModels),
        ),
      };
    }),
    ...projectOperationSpecs(contract.operations),
    operationsJsonSchema: projectOperationsJsonSchema(
      contract.operationsSchema,
    ),
  };
}
