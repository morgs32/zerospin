import { encodeShape } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

import type { IAnyAggregateActorRelease } from '../aggregateActor/types.ts';
import type { IContractRelease } from '../contracts/types.ts';
import type { IAnyServiceActorRelease } from '../serviceActor/types.ts';
import { projectModelSpec } from '../system/project/projectModelSpec.ts';
import { projectSortedRecord } from '../system/project/projectSortedRecord.ts';

import type { IActorSpec } from './ReleaseSpecSchemas.ts';

export function makeActorSpec(
  actor: IAnyAggregateActorRelease | IAnyServiceActorRelease,
): IActorSpec {
  const { authentication, session, publishTo } = actor;
  return {
    name: actor.name,
    version: actor.version,
    ...(actor.aggregateApis
      ? {
          authorize: {
            aggregateApis: projectSortedRecord(
              actor.aggregateApis,
              provider => ({
                aggregateName: provider.name,
                aggregateVersion: provider.version,
              }),
            ),
          },
        }
      : {}),
    ...(actor.identityBindings
      ? { identityBindings: actor.identityBindings }
      : {}),
    deprecated: {
      contracts: projectSortedRecord(
        actor.deprecated.contracts,
        (contract: IContractRelease) => contract.version,
      ),
    },
    models: projectSortedRecord(actor.db.models, model => model.version),
    guards: Object.keys(actor.guards).sort(),
    contracts: projectSortedRecord(
      actor.contracts,
      (contract: IContractRelease) => contract.version,
    ),
    ...(publishTo
      ? {
          publishTo: {
            serviceName: publishTo.service.name,
            serviceVersion: publishTo.version,
            exposedModels: projectSortedRecord(
              publishTo.exposedModels,
              projectModelSpec,
            ),
          },
        }
      : {}),
    ...(session
      ? {
          session: {
            exposedModels: projectSortedRecord(
              session.exposedModels,
              projectModelSpec,
            ),
            initialize: session.initialize !== undefined,
          },
        }
      : {}),
    ...(authentication && actor.claimsSchema
      ? {
          authentication: {
            identity: encodeShape(authentication.identity),
            credentialsJsonSchema: Schema.toJsonSchemaDocument(
              authentication.credentialsSchema,
            ),
            claimsJsonSchema: Schema.toJsonSchemaDocument(actor.claimsSchema),
          },
        }
      : {}),
    selections: projectSortedRecord(actor.capturedSelections, selection => ({
      modelName: selection.model.modelName,
      definition: selection.definition,
    })),
  };
}
