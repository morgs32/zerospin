import { mapValues } from 'es-toolkit';

import { isOrdinaryContract } from '../contracts/make/constructContractRelease.ts';
import type { IAnyContracts, IContractRelease } from '../contracts/types.ts';
import { protectedKeys } from '../identity/makeIdentity.ts';
import { isPrivateSubscriptionCommandName } from '../models/selectionInput.ts';

import {
  includesContractVersion,
  type IExecutionDeclarations,
} from './executionContracts.ts';
import { isTrustedCommandName } from './trustedCommandName.ts';

/** Every release and Actor binding must select the same canonical implementation. */
export function validateReleaseContractGrants(
  release: IExecutionDeclarations,
  inventory: IAnyContracts,
): void {
  const validate = (
    grants: IAnyContracts,
    context: string,
    kind: string,
    accepts: (contract: IContractRelease) => boolean,
  ) => {
    mapValues(grants, (contract, name) => {
      if (name !== contract.commandName) {
        throw new Error(
          `Contract key ${name} must match ${contract.commandName}`,
        );
      }
      if (!accepts(contract)) {
        throw new Error(`${context} contract ${name} must be ${kind}`);
      }
      if (inventory[name] !== contract) {
        throw new Error(`Conflicting canonical contract ${name}`);
      }
    });
  };
  for (const name of Object.keys(release.contracts)) {
    if (!isTrustedCommandName(name)) {
      throw new Error(`Reserved trusted command name ${name}`);
    }
  }
  for (const name of Object.keys(release.scheduled)) {
    if (isPrivateSubscriptionCommandName(name)) {
      throw new Error(`Subscription reserves command ${name}`);
    }
  }
  validate(release.contracts, 'Trusted grant', 'ordinary', isOrdinaryContract);
  validate(
    release.external,
    'External grant',
    'external',
    contract =>
      contract.external !== undefined &&
      contract.agentResource === undefined &&
      contract.continues === undefined,
  );
  validate(
    release.scheduled,
    'Scheduled registration',
    'Agent-only',
    contract =>
      contract.agentResource !== undefined &&
      contract.external === undefined &&
      contract.continues === undefined,
  );
  const canSchedule = (contract: IContractRelease) =>
    isOrdinaryContract(contract) &&
    !protectedKeys(contract.payload).length &&
    !isPrivateSubscriptionCommandName(contract.commandName);
  validate(
    release.scheduledContracts ?? {},
    'Owner schedule',
    'ordinary and free of protected payload fields',
    canSchedule,
  );
  mapValues(release.actors, (actor, name) => {
    validate(
      actor.scheduledContracts ?? {},
      `Actor ${name} schedule`,
      'ordinary',
      canSchedule,
    );
    validate(actor.contracts, `Actor ${name}`, 'ordinary', isOrdinaryContract);
    const initializer = actor.session?.initialize?.command;
    if (initializer) {
      validate(
        { [initializer.commandName]: initializer },
        `Actor ${name} Session initializer`,
        'ordinary',
        contract =>
          isOrdinaryContract(contract) &&
          !isPrivateSubscriptionCommandName(contract.commandName),
      );
    }
    mapValues(actor.historicalContracts, (contract, commandName) => {
      const canonical = inventory[commandName];
      if (canonical && !includesContractVersion(canonical, contract)) {
        throw new Error(
          `Conflicting historical Actor contract ${name}.${commandName}`,
        );
      }
    });
  });
}
