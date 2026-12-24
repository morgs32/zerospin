import { mapValues } from 'es-toolkit';

import type { ISystem } from '../../types.ts';

import { validateOwnerContractVersions } from './validateOwnerContractVersions.ts';

/** One aggregate contract identity has one canonical contract. */
export function validateAggregateContractVersions(system: ISystem): void {
  mapValues(system.aggregates, (aggregateRegistry, aggregateName) => {
    validateOwnerContractVersions(
      aggregateRegistry.releases,
      `aggregate contract ${aggregateName}`,
    );
  });
}
