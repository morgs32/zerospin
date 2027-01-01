import { resolveInitializationCommand } from '@zerospin/core/actor/resolveInitializationCommand';
import type { EncodedServiceCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import {
  isNonExternalContract,
  isServiceContract,
} from '@zerospin/core/contracts/make/constructContractRelease';
import { executionContracts } from '@zerospin/core/declaration/executionContracts';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';

import { findActorReplayGrant } from '../../ownerOperations/findActorReplayGrant.js';
import {
  findOriginalSystemContract,
  usesReleaseGrant,
} from '../../ownerOperations/findOriginalSystemContract.js';

export function findServiceExecutionContract(
  release: IAnyServiceRelease,
  command: typeof EncodedServiceCommandSchema.Type,
) {
  const original = command.serviceVersion === release.version;
  const { commandName } = command;
  const contract =
    'schedule' in command
      ? release.actors[command.schedule.actorName]?.scheduledContracts?.[
          commandName
        ]
      : 'actorName' in command
        ? original
          ? command.origin === 'initialization'
            ? resolveInitializationCommand(
                release.actors[command.actorName],
                commandName,
              )
            : release.actors[command.actorName]?.contracts[commandName]
          : command.origin === 'initialization'
            ? resolveInitializationCommand(
                release.actors[command.actorName],
                commandName,
              )
            : findActorReplayGrant(
                release.actors[command.actorName],
                executionContracts(release),
                commandName,
              )
        : usesReleaseGrant(command) && original
          ? findOriginalSystemContract(release, command)
          : executionContracts(release)[commandName];
  return isServiceContract(contract) && isNonExternalContract(contract)
    ? contract
    : undefined;
}
