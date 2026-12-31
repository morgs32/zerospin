import type {
  IAggregateCommand,
  IServiceCommand,
} from '@zerospin/core/contracts/types';
import type { IExecutionDeclarations } from '@zerospin/core/declaration/executionContracts';

type IReleaseCommand = Exclude<
  Extract<
    IAggregateCommand | IServiceCommand,
    { origin: 'direct' | 'operation' | 'subscription' }
  >,
  { actorName: string }
>;

/** A trusted operation destination and a trusted direct call both require an explicit grant.
 * A subscription update uses its private declaration instead. */
export function usesReleaseGrant(
  command: IAggregateCommand | IServiceCommand,
): command is IReleaseCommand {
  return (
    command.origin === 'operation' ||
    command.origin === 'subscription' ||
    (command.origin === 'direct' && !('actorName' in command))
  );
}

/** Check the addressed release's original authority. Replay support uses its own inventory. */
export function findOriginalSystemContract(
  release: IExecutionDeclarations | undefined,
  command: IReleaseCommand,
) {
  const { origin, commandName, contractVersion } = command;
  const contract =
    origin === 'subscription'
      ? release?.selectionContracts[commandName]
      : release?.contracts[commandName];
  return contract?.version === contractVersion ? contract : undefined;
}
