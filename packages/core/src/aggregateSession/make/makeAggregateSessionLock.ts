import {
  projectSessionContracts,
  projectSessionModels,
} from '../../system/project/projectSessionFacts.ts';
import type { IAggregateSessionLock } from '../AggregateSessionLockSchema.ts';
import { getAggregateSessionModels } from '../executionDefinition.ts';
import type { IAggregateSessionDefinition } from '../types.ts';

export const makeAggregateSessionLock = (
  sessionDefinition: Omit<IAggregateSessionDefinition, 'systemName'>,
): IAggregateSessionLock => {
  return {
    sessionName: sessionDefinition.sessionName,
    origin: {
      kind: 'actor',
      actorName: sessionDefinition.actorName,
      actorVersion: sessionDefinition.actorVersion,
    },
    models: projectSessionModels(getAggregateSessionModels(sessionDefinition)),
    contracts: projectSessionContracts(sessionDefinition.contracts),
  };
};
