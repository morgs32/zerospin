import { encodeShape } from '@zerospin/shapes';

import { compileIdentityBindings } from '../../declaration/validateActorContracts.ts';
import { isSubscribed } from '../../models/selectionModels.ts';
import {
  projectSessionContracts,
  projectSessionModels,
} from '../../system/project/projectSessionFacts.ts';
import type { IAggregateSessionLock } from '../AggregateSessionLockSchema.ts';
import { getAggregateSessionModels } from '../executionDefinition.ts';
import type { IAggregateSessionDefinition } from '../types.ts';

export const makeAggregateSessionLock = (
  sessionDefinition: Omit<
    IAggregateSessionDefinition,
    'systemName' | 'identityBindings'
  >,
  storageModels = getAggregateSessionModels(sessionDefinition),
): IAggregateSessionLock => {
  const models = getAggregateSessionModels(sessionDefinition);
  const serviceModels = Object.keys(models)
    .filter(name => isSubscribed(storageModels, name))
    .sort();
  return {
    ...(serviceModels.length ? { serviceModels } : {}),
    aggregateName: sessionDefinition.aggregateName,
    aggregateVersion: sessionDefinition.aggregateVersion,
    identity: encodeShape(sessionDefinition.identity),
    identityBindings: compileIdentityBindings(sessionDefinition),
    sessionName: sessionDefinition.sessionName,
    origin: {
      kind: 'actor',
      actorName: sessionDefinition.actorName,
      actorVersion: sessionDefinition.actorVersion,
    },
    models: projectSessionModels(models),
    contracts: projectSessionContracts(sessionDefinition.contracts),
  };
};
