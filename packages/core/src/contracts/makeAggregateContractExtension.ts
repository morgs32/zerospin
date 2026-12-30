import '@zerospin/server-only';
import type * as Effect from 'effect/Effect';

import {
  bindContractExtension,
  type IExtensionProgramProps,
} from './bindContractExtension.ts';
import {
  isAggregateContract,
  isOrdinaryContract,
} from './make/constructContractRelease.ts';
import type { IAggregateOperationDefinitions } from './operationDefinition.ts';
import type { IReadProjections } from './readProjection.ts';
import type {
  IAggregateContractExtensionIdentity,
  IAggregateContractExtensionInput,
  IAggregateContractRelease,
  IContractFailure,
  IContractOutput,
} from './types.ts';

export type IAggregateContractExtension = Readonly<{
  source: IAggregateContractRelease;
  models: IReadProjections;
  __recordsOperations?: boolean;
  operations: IAggregateOperationDefinitions;
  evaluate(
    input: Omit<IAggregateContractExtensionInput, 'failures'>,
  ): Effect.Effect<readonly IContractOutput[], IContractFailure, unknown>;
}>;

const extensions = new WeakSet<object>();

export function isAggregateContractExtension(
  value: unknown,
): value is IAggregateContractExtension {
  return typeof value === 'object' && value !== null && extensions.has(value);
}

/** Bind a server-only program to the exact shared contract it extends. */
export function makeAggregateContractExtension<
  const CONTRACT extends IAggregateContractRelease & {
    readonly external?: never;
    readonly agentResource?: never;
    readonly continues?: never;
  },
  const MODELS extends IReadProjections,
  const OPERATIONS extends IAggregateOperationDefinitions,
  PROGRAM extends Effect.Effect<void, IContractFailure, unknown>,
>(
  source: CONTRACT,
  props: IExtensionProgramProps<
    CONTRACT,
    MODELS,
    OPERATIONS,
    IAggregateContractExtensionIdentity,
    PROGRAM
  >,
) {
  if (!isAggregateContract(source) || !isOrdinaryContract(source)) {
    throw new Error(
      'A contract extension requires an exact ordinary Aggregate contract',
    );
  }
  const extension = bindContractExtension(
    source,
    props,
    'aggregateContractExtension.evaluate',
    ({ commandId, aggregateId }) => ({ commandId, aggregateId }),
  );
  extensions.add(extension);
  return extension;
}
