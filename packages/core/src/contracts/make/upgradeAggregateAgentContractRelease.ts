import type { Effect, Schema } from 'effect';

import { assertSameCoreInstance } from '../../assertSameCoreInstance.ts';
import type {
  IAgentContractBehavior,
  IAgentContractRelease,
  IAgentResource,
} from '../agentContract.ts';
import { AggregateContractRelease } from '../AggregateContractRelease.ts';
import type { IFailures } from '../failures.ts';
import type { IAggregateOperationDefinitions } from '../operationDefinition.ts';
import type {
  IAssertReadProjectionPatch,
  IReadProjection,
} from '../readProjection.ts';
import type { IAggregateContractRelease, IContractFailure } from '../types.ts';

import {
  constructUpgradedAgentContractRelease,
  isAggregateContract,
  readConstructedContract,
  type IPatchedModels,
} from './constructContractRelease.ts';

export function upgradeAggregateAgentContractRelease<
  PREVIOUS extends IAggregateContractRelease & {
    readonly agentResource: IAgentResource;
  },
  const VERSION extends number,
  const MODEL_PATCH extends Readonly<Record<string, IReadProjection | null>> =
    Record<never, never>,
  const FAILURE extends IFailures = PREVIOUS['failures'],
  RESULT_SCHEMA extends Schema.Codec<unknown, unknown> | undefined =
    NonNullable<PREVIOUS['result']>,
  GUARD_REQUIREMENTS = NonNullable<PREVIOUS['__guardRequirements']>,
  const OPERATIONS extends IAggregateOperationDefinitions = Record<
    never,
    never
  >,
  PROGRAM extends Effect.Effect<unknown, IContractFailure, unknown> =
    NonNullable<PREVIOUS['__program']>,
>(
  contract: PREVIOUS,
  props: {
    version: VERSION;
    resource?: never;
    models?: MODEL_PATCH &
      IAssertReadProjectionPatch<PREVIOUS['models'], NoInfer<MODEL_PATCH>>;
    operations?: OPERATIONS;
  } & IAgentContractBehavior<
    PREVIOUS['agentResource'],
    IPatchedModels<PREVIOUS['models'], MODEL_PATCH>,
    FAILURE,
    RESULT_SCHEMA,
    GUARD_REQUIREMENTS,
    Omit<PREVIOUS['operations'], keyof OPERATIONS> & OPERATIONS,
    PROGRAM,
    { aggregateId: string },
    Effect.Success<NonNullable<PREVIOUS['__program']>>
  >,
) {
  assertSameCoreInstance({
    value: contract,
    expected: AggregateContractRelease,
    kind: 'AggregateContractRelease',
  });
  if (!isAggregateContract(contract)) {
    throw new Error('A canonical aggregate contract version is required');
  }
  return readConstructedContract<
    IAggregateContractRelease<
      IAgentContractRelease<
        PREVIOUS['commandName'],
        PREVIOUS['agentResource'],
        VERSION,
        IPatchedModels<PREVIOUS['models'], MODEL_PATCH>,
        FAILURE,
        RESULT_SCHEMA,
        GUARD_REQUIREMENTS,
        Omit<PREVIOUS['operations'], keyof OPERATIONS> & OPERATIONS,
        PROGRAM,
        { aggregateId: string },
        PREVIOUS
      >
    >
  >(constructUpgradedAgentContractRelease(contract, props));
}
