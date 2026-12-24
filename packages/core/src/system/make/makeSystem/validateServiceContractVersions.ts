import { mapValues } from 'es-toolkit';

import type { ISystem } from '../../types.ts';

import { validateOwnerContractVersions } from './validateOwnerContractVersions.ts';

/** One service contract identity has one canonical contract. */
export function validateServiceContractVersions(system: ISystem): void {
  mapValues(system.services, (serviceRegistry, serviceName) => {
    validateOwnerContractVersions(
      serviceRegistry.releases,
      `service contract ${serviceName}`,
    );
  });
}
