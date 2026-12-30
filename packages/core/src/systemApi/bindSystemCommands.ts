import type { IAnyError } from '@zerospin/error';
import type * as Effect from 'effect/Effect';

import type { ICommandOutcome } from '../contracts/CommandOutcomeSchema.ts';
import { isOrdinaryContract } from '../contracts/make/constructContractRelease.ts';
import type { IAnyContracts } from '../contracts/types.ts';
import { isTrustedCommandName } from '../declaration/trustedCommandName.ts';
import type { IInferPayloadInput } from '../models/types.ts';
import type { IApiFailure } from '../utils/getApi/getApi.ts';

type ISubmitSystemCommand = (
  contractName: string,
  payload: Record<string, unknown>,
) => Effect.Effect<ICommandOutcome, IApiFailure | IAnyError>;

export type ISystemCommands<CONTRACTS extends IAnyContracts> = {
  readonly [NAME in keyof CONTRACTS]: (
    payload: keyof CONTRACTS[NAME]['payload'] extends never
      ? Record<string, never>
      : IInferPayloadInput<CONTRACTS[NAME]['payload']>,
  ) => ReturnType<ISubmitSystemCommand>;
};

export function bindSystemCommands<CONTRACTS extends IAnyContracts>(
  contracts: CONTRACTS,
  submit: ISubmitSystemCommand,
): ISystemCommands<CONTRACTS>;
export function bindSystemCommands(
  contracts: IAnyContracts,
  submit: ISubmitSystemCommand,
): unknown {
  return Object.fromEntries(
    Object.entries(contracts)
      .filter(
        ([name, contract]) =>
          isTrustedCommandName(name) && isOrdinaryContract(contract),
      )
      .map(([name]) => [
        name,
        (payload: Record<string, unknown>) => submit(name, payload),
      ]),
  );
}
