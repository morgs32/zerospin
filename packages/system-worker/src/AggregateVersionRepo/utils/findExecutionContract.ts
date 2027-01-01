import { resolveInitializationCommand } from '@zerospin/core/actor/resolveInitializationCommand';
import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import {
  isAggregateContract,
  isNonExternalContract,
} from '@zerospin/core/contracts/make/constructContractRelease';
import type { IAggregateCommand } from '@zerospin/core/contracts/types';
import { executionContracts } from '@zerospin/core/declaration/executionContracts';

import { findActorReplayGrant } from '../../ownerOperations/findActorReplayGrant.js';
import {
  findOriginalSystemContract,
  usesReleaseGrant,
} from '../../ownerOperations/findOriginalSystemContract.js';

export function findExecutionContract(
  release: IAnyAggregateRelease,
  command: IAggregateCommand,
) {
  const original = command.aggregateVersion === release.version;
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
  return isAggregateContract(contract) && isNonExternalContract(contract)
    ? contract
    : undefined;
}
