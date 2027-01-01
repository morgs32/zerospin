import { encodeShape } from '@zerospin/shapes';

import { compileIdentityBindings } from '../../declaration/validateActorContracts.ts';
import {
  projectSessionContracts,
  projectSessionModels,
  projectSessionSourceNames,
} from '../../system/project/projectSessionFacts.ts';
import type { IAggregateSessionLock } from '../AggregateSessionLockSchema.ts';
import type { IAggregateSessionDefinition } from '../types.ts';

export const makeAggregateSessionLock = (
  sessionDefinition: Omit<
    IAggregateSessionDefinition,
    'systemName' | 'identityBindings'
  >,
): IAggregateSessionLock => {
  const { models } = sessionDefinition;
  const serviceModels = projectSessionSourceNames(
    models,
    sessionDefinition.serviceModels,
  );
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
    models: projectSessionModels(models, serviceModels),
    contracts: projectSessionContracts(sessionDefinition.contracts),
  };
};
