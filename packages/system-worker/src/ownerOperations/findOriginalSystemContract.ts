import type {
  IAggregateCommand,
  IServiceCommand,
} from '@zerospin/core/contracts/types';
import type { IExecutionDeclarations } from '@zerospin/core/declaration/executionContracts';

/** Check the addressed release's original authority. Replay support uses its own inventory. */
export function findOriginalSystemContract(
  release: IExecutionDeclarations | undefined,
  command: Extract<IAggregateCommand | IServiceCommand, { kind: 'system' }>,
) {
  const { origin, commandName, contractVersion } = command;
  const contract =
    origin === 'selection'
      ? release?.selectionContracts[commandName]
      : release?.contracts[commandName];
  return contract?.version === contractVersion ? contract : undefined;
}
