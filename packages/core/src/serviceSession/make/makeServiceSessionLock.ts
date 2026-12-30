import { encodeShape } from '@zerospin/shapes';

import { compileIdentityBindings } from '../../declaration/validateActorContracts.ts';
import { aggregateSourceModel } from '../../models/selectionModels.ts';
import {
  projectSessionContracts,
  projectSessionModels,
} from '../../system/project/projectSessionFacts.ts';
import type { IServiceSessionLock } from '../ServiceSessionLockSchema.ts';
import type { IServiceSessionDefinition } from '../types.ts';

export const makeServiceSessionLock = (
  sessionDefinition: Omit<
    IServiceSessionDefinition,
    'systemName' | 'identityBindings'
  >,
  storageModels = sessionDefinition.models,
): IServiceSessionLock => {
  const aggregateModels = Object.keys(sessionDefinition.models)
    .filter(name => aggregateSourceModel(storageModels, name))
    .sort();
  return {
    ...(aggregateModels.length ? { aggregateModels } : {}),
    serviceName: sessionDefinition.serviceName,
    serviceVersion: sessionDefinition.serviceVersion,
    identity: encodeShape(sessionDefinition.identity),
    identityBindings: compileIdentityBindings(sessionDefinition),
    sessionName: sessionDefinition.sessionName,
    actorName: sessionDefinition.actorName,
    actorVersion: sessionDefinition.actorVersion,
    models: projectSessionModels(sessionDefinition.models),
    contracts: projectSessionContracts(sessionDefinition.contracts),
  };
};
