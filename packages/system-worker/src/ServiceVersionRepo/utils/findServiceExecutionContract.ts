import type { EncodedServiceCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import {
  isNonExternalContract,
  isServiceContract,
} from '@zerospin/core/contracts/make/constructContractRelease';
import { executionContracts } from '@zerospin/core/declaration/executionContracts';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';

import { findActorReplayGrant } from '../../ownerOperations/findActorReplayGrant.js';
import { findOriginalSystemContract } from '../../ownerOperations/findOriginalSystemContract.js';

export function findServiceExecutionContract(
  release: IAnyServiceRelease,
  command: typeof EncodedServiceCommandSchema.Type,
) {
  const original = command.serviceVersion === release.version;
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
  return isServiceContract(contract) && isNonExternalContract(contract)
    ? contract
    : undefined;
}
