import { encodeShape } from '@zerospin/shapes';

import { compileIdentityBindings } from '../../declaration/validateActorContracts.ts';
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
): IServiceSessionLock => {
  const { models, aggregateModels: selected = {} } = sessionDefinition;
  const aggregateModels = Object.keys(models)
    .filter(name => Object.hasOwn(selected, name))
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
    models: projectSessionModels(models),
    contracts: projectSessionContracts(sessionDefinition.contracts),
  };
};
