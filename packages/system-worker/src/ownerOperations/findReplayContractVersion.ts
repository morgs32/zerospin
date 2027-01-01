import type { ISystemSpec } from '@zerospin/core/system/types';

import type { IAdmittedAggregateCommand } from '../AggregateChain/types.js';
import type { IServiceCommandOccurrence } from '../ServiceChain/types.js';

import { findActorReplayGrant } from './findActorReplayGrant.js';

type IOwner = ISystemSpec['aggregates' | 'services'][string];

/** Select the same receiving grant as local execution before requesting a source adapter. */
export function findReplayContractVersion(
  owner: IOwner,
  release: IOwner['releases'][string],
  command: IAdmittedAggregateCommand | IServiceCommandOccurrence,
) {
  const { commandName } = command;
  let version: number | undefined;
  if ('schedule' in command) {
    const { actorName } = command.schedule;
    const actorVersion = release.actors[actorName];
    if (actorVersion === undefined) return null;
    version =
      owner.actorVersions[actorName]?.[actorVersion]?.scheduledContracts?.[
        commandName
      ];
  } else if ('actorName' in command) {
    const actorVersion = release.actors[command.actorName];
    if (actorVersion === undefined) return null;
    const actor = owner.actorVersions[command.actorName]?.[actorVersion];
    if (command.origin === 'initialization') {
      const initializer = actor?.session?.initialize;
      if (initializer?.commandName === commandName)
        version = initializer.contractVersion;
    } else {
      version = findActorReplayGrant(actor, release.contracts, commandName);
    }
  } else {
    version = release.contracts[commandName];
  }
  if (version === undefined) return null;
  const contract = owner.contractVersions[commandName]?.[version];
  return contract?.external === undefined ? (contract?.version ?? null) : null;
}
