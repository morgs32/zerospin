import type { IServiceSessionDefinition } from '../types.ts';

import { makeServiceSessionLock } from './makeServiceSessionLock.ts';

export function makeServiceSessionSpec(
  definition: Omit<
    IServiceSessionDefinition,
    'systemName' | 'identityBindings'
  >,
  storageModels = definition.models,
) {
  const serviceSessionLock = makeServiceSessionLock(definition, storageModels);
  const modelNames: readonly string[] = definition.modelNames.toSorted();

  return {
    kind: 'service' as const,
    actorName: definition.actorName,
    actorVersion: definition.actorVersion,
    serviceName: definition.serviceName,
    serviceVersion: definition.serviceVersion,
    sessionName: definition.sessionName,
    modelNames,
    models: serviceSessionLock.models,
    contracts: serviceSessionLock.contracts,
    serviceSessionLock,
  };
}

export type IServiceSessionSpec = ReturnType<typeof makeServiceSessionSpec>;
