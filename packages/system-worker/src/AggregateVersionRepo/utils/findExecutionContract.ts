import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { isNonExternalContract } from '@zerospin/core/contracts/make/constructContractRelease';
import type { IAggregateCommand } from '@zerospin/core/contracts/types';

import { findActorReplayGrant } from '../../ownerOperations/findActorReplayGrant.js';

export function findExecutionContract(
  release: IAnyAggregateRelease,
  command: IAggregateCommand,
) {
  const contract =
    command.kind === 'actor'
      ? command.aggregateVersion === release.version
        ? release.actors[command.actorName]?.contracts[command.commandName]
        : findActorReplayGrant(
            release.actors[command.actorName],
            command.commandName,
          )
      : release.contracts[command.commandName];
  return contract !== undefined && isNonExternalContract(contract)
    ? contract
    : undefined;
}
