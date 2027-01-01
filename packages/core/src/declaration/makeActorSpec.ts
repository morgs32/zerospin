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
  const { authentication, session, exposedModels } = actor;
  return {
    name: actor.name,
    version: actor.version,
    ...(actor.ownerWide
      ? {
          ownerWide: {
            identityShape: encodeShape(actor.ownerWide.identityShape),
            identity: actor.ownerWide.identity,
          },
        }
      : {}),
    ...(actor.membership ? { membership: actor.membership } : {}),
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
    ...(session
      ? {
          session:
            session.initialize === undefined
              ? {}
              : {
                  initialize: {
                    commandName: session.initialize.command.commandName,
                    contractVersion: session.initialize.command.version,
                  },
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
