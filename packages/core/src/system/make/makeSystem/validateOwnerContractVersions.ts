import { isEqual } from 'es-toolkit';

import type { IContractRelease } from '../../../contracts/types.ts';
import {
  releaseContractDefinitions,
  type IExecutionDeclarations,
} from '../../../declaration/executionContracts.ts';

/** Independent roots can bypass upgrade checks when authors assemble multiple releases. */
export function validateOwnerContractVersions(
  releases: Readonly<Record<number, IExecutionDeclarations>>,
  context: string,
) {
  const versions = new Map<string, IContractRelease>();
  const roots = new Map<string, IContractRelease>();
  const validate = (contract: IContractRelease): void => {
    const { commandName, version, agentResource } = contract;
    const identity = `${commandName}@${version}`;
    const previous = versions.get(identity);
    if (previous === contract) return;
    if (previous !== undefined) {
      throw new Error(`Conflicting ${context}.${identity}`);
    }
    versions.set(identity, contract);
    if (contract.previous !== undefined) {
      validate(contract.previous);
    } else {
      const root = roots.get(commandName);
      if (
        root !== undefined &&
        (root.continues === undefined) !== (contract.continues === undefined)
      ) {
        throw new Error(
          'A continuation cannot share a contract name with an invocation grant',
        );
      }
      if (root !== undefined && !isEqual(root.agentResource, agentResource)) {
        throw new Error(
          `Changing the Agent-only status or resource of ${context}.${commandName} requires a new contract name`,
        );
      }
      if (root !== undefined && agentResource !== undefined) {
        throw new Error(
          `Disconnected ${context}.${commandName} versions must use the Agent-only upgrade factory`,
        );
      }
      roots.set(commandName, contract);
    }
    if (contract.next !== undefined) validate(contract.next);
  };
  for (const release of Object.values(releases)) {
    for (const contract of releaseContractDefinitions(release)) {
      validate(contract);
    }
  }
}
