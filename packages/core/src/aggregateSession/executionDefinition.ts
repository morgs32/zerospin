import type { IAggregateContractRelease } from '../contracts/types.ts';

import type { IAggregateSessionDefinition } from './types.ts';

export type IInferAggregateSessionExecutionContract<ENTRY> = Extract<
  ENTRY,
  IAggregateContractRelease
>;

/** Resolve canonical contracts directly, without retaining a normalized registry. */
export function getAggregateSessionContract(
  sessionDefinition: Pick<IAggregateSessionDefinition, 'contracts'>,
  contractName: string,
): IAggregateContractRelease | undefined {
  return sessionDefinition.contracts[contractName];
}
