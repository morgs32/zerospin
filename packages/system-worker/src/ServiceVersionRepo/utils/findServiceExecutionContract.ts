import type { RetainedServiceCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { isNonExternalContract } from '@zerospin/core/contracts/make/constructContractRelease';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';

import { findActorReplayGrant } from '../../ownerOperations/findActorReplayGrant.js';

export function findServiceExecutionContract(
  release: IAnyServiceRelease,
  command: typeof RetainedServiceCommandSchema.Type,
) {
  const contract =
    command.kind === 'actor'
      ? command.serviceVersion === release.version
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
