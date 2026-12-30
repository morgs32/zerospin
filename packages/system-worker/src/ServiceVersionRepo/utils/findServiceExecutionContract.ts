import type { EncodedServiceCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import {
  isNonExternalContract,
  isServiceContract,
} from '@zerospin/core/contracts/make/constructContractRelease';
import { executionContracts } from '@zerospin/core/declaration/assembleOwnerContracts';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';

import { findActorReplayGrant } from '../../ownerOperations/findActorReplayGrant.js';

export function findServiceExecutionContract(
  release: IAnyServiceRelease,
  command: typeof EncodedServiceCommandSchema.Type,
) {
  const contract =
    command.kind === 'actor'
      ? command.serviceVersion === release.version
        ? release.actors[command.actorName]?.contracts[command.commandName]
        : findActorReplayGrant(
            release.actors[command.actorName],
            command.commandName,
          )
      : executionContracts(release)[command.commandName];
  return isServiceContract(contract) && isNonExternalContract(contract)
    ? contract
    : undefined;
}
