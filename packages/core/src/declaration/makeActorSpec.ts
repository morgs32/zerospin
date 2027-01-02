import { encodeShape } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

import { serializeAccessSchema } from '../actor/ActorAccessSchema.ts';
import type { IAnyAggregateActorRelease } from '../aggregateActor/types.ts';
import type { IContractRelease } from '../contracts/types.ts';
import type { IAnyServiceActorRelease } from '../serviceActor/types.ts';
import { projectModelSpec } from '../system/project/projectModelSpec.ts';
import { projectSortedRecord } from '../system/project/projectSortedRecord.ts';

import type { IActorSpec } from './ReleaseSpecSchemas.ts';

export function makeActorSpec(
  actor: IAnyAggregateActorRelease | IAnyServiceActorRelease,
): IActorSpec {
  const { authentication, initialize, exposedModels } = actor;
  return {
    name: actor.name,
    version: actor.version,
    ...(actor.capturedIdentities
      ? {
          identities: {
            modelName: actor.capturedIdentities.model.modelName,
            definition: actor.capturedIdentities.definition,
            joinedModels: [...actor.capturedIdentities.joinedModels].sort(),
          },
        }
      : {}),
    ...(actor.subscribable ? { subscribable: true } : {}),
    ...(actor.accessSchema
      ? {
          accessSchema: serializeAccessSchema(actor.accessSchema),
        }
      : {}),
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
    historicalContracts: projectSortedRecord(
      actor.historicalContracts,
      (contract: IContractRelease) => contract.version,
    ),
    ...(actor.scheduledContracts
      ? {
          scheduledContracts: projectSortedRecord(
            actor.scheduledContracts,
            (contract: IContractRelease) => contract.version,
          ),
        }
      : {}),
    ...(actor.onEvaluatedCommand
      ? {
          onEvaluatedCommand: true as const,
          ownedModels: projectSortedRecord(
            actor.ownedModels ?? {},
            projectModelSpec,
          ),
        }
      : {}),
    models: projectSortedRecord(actor.db.models, model => model.version),
    guards: Object.keys(actor.guards).sort(),
    contracts: projectSortedRecord(
      actor.contracts,
      (contract: IContractRelease) => contract.version,
    ),
    ...(exposedModels
      ? { exposedModels: projectSortedRecord(exposedModels, projectModelSpec) }
      : {}),
    ...(initialize
      ? {
          initialize: {
            commandName: initialize.command.commandName,
            contractVersion: initialize.command.version,
          },
        }
      : {}),
    ...(authentication
      ? {
          authentication: {
            identity: encodeShape(authentication.identity),
            credentialsJsonSchema: Schema.toJsonSchemaDocument(
              authentication.credentialsSchema,
            ),
          },
        }
      : {}),
    selections: projectSortedRecord(actor.capturedSelections, selection => ({
      modelName: selection.model.modelName,
      definition: selection.definition,
    })),
  };
}
