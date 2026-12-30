import { resolveContractVersion } from '@zerospin/core/contracts/resolveContractVersion';
import { executionContracts } from '@zerospin/core/declaration/assembleOwnerContracts';
import type { IServiceRegistry } from '@zerospin/core/service/types';

/** Historical declarations remain supported independently of their original Service release. */
export function resolveSupportedServiceContract(
  serviceRegistry: IServiceRegistry,
  command: { commandName: string; contractVersion: number },
) {
  for (const serviceRelease of Object.values(serviceRegistry)) {
    const entry = executionContracts(serviceRelease)[command.commandName];
    if (entry === undefined) continue;
    const contract = resolveContractVersion(entry, command.contractVersion);
    if (contract !== undefined) return contract;
  }
  return undefined;
}
