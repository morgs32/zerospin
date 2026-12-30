import { encodeShape } from '@zerospin/shapes';

import { compileIdentityBindings } from '../../declaration/validateActorContracts.ts';
import {
  projectSessionContracts,
  projectSessionModels,
} from '../../system/project/projectSessionFacts.ts';
import type { IAggregateSessionLock } from '../AggregateSessionLockSchema.ts';
import type { IAggregateSessionDefinition } from '../types.ts';

export const makeAggregateSessionLock = (
  sessionDefinition: Omit<
    IAggregateSessionDefinition,
    'systemName' | 'identityBindings'
  >,
): IAggregateSessionLock => {
  const { models, serviceModels: selected = {} } = sessionDefinition;
  const serviceModels = Object.keys(models)
    .filter(name => Object.hasOwn(selected, name))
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
