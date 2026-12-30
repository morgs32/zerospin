import '@zerospin/server-only';
import type * as Effect from 'effect/Effect';

import {
  bindContractExtension,
  type IExtensionProgramProps,
} from './bindContractExtension.ts';
import {
  isOrdinaryContract,
  isServiceContract,
} from './make/constructContractRelease.ts';
import type { IServiceOperationDefinitions } from './operationDefinition.ts';
import type { IReadProjections } from './readProjection.ts';
import type {
  IContractExtensionIdentity,
  IContractFailure,
  IContractOutput,
  IServiceContractExtensionInput,
  IServiceContractRelease,
} from './types.ts';

export type IServiceContractExtension = Readonly<{
  source: IServiceContractRelease;
  models: IReadProjections;
  __recordsOperations?: boolean;
  operations: IServiceOperationDefinitions;
  evaluate(
    input: Omit<IServiceContractExtensionInput, 'failures'>,
  ): Effect.Effect<readonly IContractOutput[], IContractFailure, unknown>;
}>;

const extensions = new WeakSet<object>();

export function isServiceContractExtension(
  value: unknown,
): value is IServiceContractExtension {
  return typeof value === 'object' && value !== null && extensions.has(value);
}

/** Bind a server-only program to the exact shared contract it extends. */
export function makeServiceContractExtension<
  const CONTRACT extends IServiceContractRelease & {
    readonly external?: never;
    readonly agentResource?: never;
    readonly continues?: never;
  },
  const MODELS extends IReadProjections,
  const OPERATIONS extends IServiceOperationDefinitions,
  PROGRAM extends Effect.Effect<void, IContractFailure, unknown>,
>(
  source: CONTRACT,
  props: IExtensionProgramProps<
    CONTRACT,
    MODELS,
    OPERATIONS,
    IContractExtensionIdentity,
    PROGRAM
  >,
) {
  if (!isServiceContract(source) || !isOrdinaryContract(source)) {
    throw new Error(
      'A contract extension requires an exact ordinary Service contract',
    );
  }
  const extension = bindContractExtension(
    source,
    props,
    'serviceContractExtension.evaluate',
    ({ commandId }) => ({ commandId }),
  );
  extensions.add(extension);
  return extension;
}
