import { encodeShape } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

import type { IAnyAggregateActorRelease } from '../aggregateActor/types.ts';
import type { IContractRelease } from '../contracts/types.ts';
import type { IAnyServiceActorRelease } from '../serviceActor/types.ts';
import { projectModelSpec } from '../system/project/projectModelSpec.ts';
import { projectSortedRecord } from '../system/project/projectSortedRecord.ts';

import type { IActorSpec } from './ReleaseSpecSchemas.ts';

type IActorSpecDeclaration = Pick<
  IAnyAggregateActorRelease | IAnyServiceActorRelease,
  | 'name'
  | 'version'
  | 'contracts'
  | 'exposedModels'
  | 'claimsSchema'
  | 'authentication'
  | 'capturedSelections'
> &
  Pick<IAnyAggregateActorRelease, 'sessionAccess' | 'identityBindings'>;

export function makeActorSpec(actor: IActorSpecDeclaration): IActorSpec {
  const identity =
    'identity' in actor.authentication
      ? actor.authentication.identity
      : undefined;
  return {
    name: actor.name,
    version: actor.version,
    ...(actor.sessionAccess
      ? {
          sessionAccess: {
            aggregateApis: projectSortedRecord(
              actor.sessionAccess.aggregateApis ?? {},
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
    contracts: projectSortedRecord(
      actor.contracts,
      (contract: IContractRelease) => contract.version,
    ),
    exposedModels: projectSortedRecord(actor.exposedModels, projectModelSpec),
    authentication: {
      ...(identity ? { identity: encodeShape(identity) } : {}),
      credentialsJsonSchema: Schema.toJsonSchemaDocument(
        actor.authentication.credentialsSchema,
      ),
      claimsJsonSchema: Schema.toJsonSchemaDocument(actor.claimsSchema),
    },
    selections: projectSortedRecord(actor.capturedSelections, selection => ({
      modelName: selection.model.modelName,
      definition: selection.definition,
    })),
  };
}
