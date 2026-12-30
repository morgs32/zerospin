import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import {
  isAggregateContract,
  isNonExternalContract,
} from '@zerospin/core/contracts/make/constructContractRelease';
import type { IAggregateCommand } from '@zerospin/core/contracts/types';
import { executionContracts } from '@zerospin/core/declaration/executionContracts';

import { findActorReplayGrant } from '../../ownerOperations/findActorReplayGrant.js';
import { findOriginalSystemContract } from '../../ownerOperations/findOriginalSystemContract.js';

export function findExecutionContract(
  release: IAnyAggregateRelease,
  command: IAggregateCommand,
) {
  const original = command.aggregateVersion === release.version;
  const contract =
    command.kind === 'actor'
      ? original
        ? release.actors[command.actorName]?.contracts[command.commandName]
        : findActorReplayGrant(
            release.actors[command.actorName],
            command.commandName,
          )
      : command.kind === 'system' && original
        ? findOriginalSystemContract(release, command)
        : executionContracts(release)[command.commandName];
  return isAggregateContract(contract) && isNonExternalContract(contract)
    ? contract
    : undefined;
}
