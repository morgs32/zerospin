import { encodeShape } from '@zerospin/shapes';

import { compileIdentityBindings } from '../../declaration/validateActorContracts.ts';
import {
  projectSessionContracts,
  projectSessionModels,
  projectSessionSourceNames,
} from '../../system/project/projectSessionFacts.ts';
import type { IServiceSessionLock } from '../ServiceSessionLockSchema.ts';
import type { IServiceSessionDefinition } from '../types.ts';

export const makeServiceSessionLock = (
  sessionDefinition: Omit<
    IServiceSessionDefinition,
    'systemName' | 'identityBindings'
  >,
): IServiceSessionLock => {
  const { models } = sessionDefinition;
  const aggregateModels = projectSessionSourceNames(
    models,
    sessionDefinition.aggregateModels,
  );
  return {
    ...(aggregateModels.length ? { aggregateModels } : {}),
    serviceName: sessionDefinition.serviceName,
    serviceVersion: sessionDefinition.serviceVersion,
    identity: encodeShape(sessionDefinition.identity),
    identityBindings: compileIdentityBindings(sessionDefinition),
    sessionName: sessionDefinition.sessionName,
    actorName: sessionDefinition.actorName,
    actorVersion: sessionDefinition.actorVersion,
    models: projectSessionModels(models, aggregateModels),
    contracts: projectSessionContracts(sessionDefinition.contracts),
  };
};
