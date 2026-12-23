import type { Effect, Schema } from 'effect';

import { assertSameCoreInstance } from '../../assertSameCoreInstance.ts';
import type {
  IAgentContractBehavior,
  IAgentContractRelease,
  IAgentResource,
} from '../agentContract.ts';
import type { IFailures } from '../failures.ts';
import type { IServiceOperationDefinitions } from '../operationDefinition.ts';
import type {
  IAssertReadProjectionPatch,
  IReadProjection,
} from '../readProjection.ts';
import { ServiceContractRelease } from '../ServiceContractRelease.ts';
import type { IContractFailure, IServiceContractRelease } from '../types.ts';

import {
  constructUpgradedAgentContractRelease,
  isServiceContract,
  readConstructedContract,
  type IPatchedModels,
} from './constructContractRelease.ts';

export function upgradeServiceAgentContractRelease<
  PREVIOUS extends IServiceContractRelease & {
    readonly agentResource: IAgentResource;
  },
  const VERSION extends number,
  const MODEL_PATCH extends Readonly<Record<string, IReadProjection | null>> =
    Record<never, never>,
  const FAILURE extends IFailures = PREVIOUS['failures'],
  RESULT_SCHEMA extends Schema.Codec<unknown, unknown> | undefined =
    NonNullable<PREVIOUS['result']>,
  GUARD_REQUIREMENTS = NonNullable<PREVIOUS['__guardRequirements']>,
  const OPERATIONS extends IServiceOperationDefinitions = Record<never, never>,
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
    { aggregateId?: never },
    Effect.Success<NonNullable<PREVIOUS['__program']>>
  >,
) {
  assertSameCoreInstance({
    value: contract,
    expected: ServiceContractRelease,
    kind: 'ServiceContractRelease',
  });
  if (!isServiceContract(contract)) {
    throw new Error('A canonical service contract version is required');
  }
  return readConstructedContract<
    IServiceContractRelease<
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
        { aggregateId?: never },
        PREVIOUS
      >
    >
  >(constructUpgradedAgentContractRelease(contract, props));
}
