import type { Effect, Schema } from 'effect';

import type {
  IAgentContractBehavior,
  IAgentContractRelease,
  IAgentResource,
} from '../agentContract.ts';
import {
  isServiceContractDefinition,
  type IServiceContractDefinition,
} from '../definition.ts';
import type { IFailures } from '../failures.ts';
import type { IServiceOperationDefinitions } from '../operationDefinition.ts';
import type {
  IAssertReadProjections,
  IReadProjections,
} from '../readProjection.ts';
import type { IContractFailure, IServiceContractRelease } from '../types.ts';

import {
  constructAgentContractRelease,
  readConstructedContract,
} from './constructContractRelease.ts';

export function makeServiceAgentContractRelease<
  NAME extends string,
  const RESOURCE extends IAgentResource,
  const VERSION extends number,
  const MODELS extends IReadProjections = Record<never, never>,
  const FAILURE extends IFailures = Record<never, never>,
  RESULT_SCHEMA extends Schema.Codec<unknown, unknown> | undefined = undefined,
  GUARD_REQUIREMENTS = never,
  const OPERATIONS extends IServiceOperationDefinitions = Record<never, never>,
  PROGRAM extends Effect.Effect<unknown, IContractFailure, unknown> =
    Effect.Effect<void>,
>(
  definition: IServiceContractDefinition<NAME>,
  props: {
    resource: RESOURCE;
    version: VERSION;
    models?: MODELS & IAssertReadProjections<NoInfer<MODELS>>;
    operations?: OPERATIONS;
  } & IAgentContractBehavior<
    RESOURCE,
    MODELS,
    FAILURE,
    RESULT_SCHEMA,
    GUARD_REQUIREMENTS,
    OPERATIONS,
    PROGRAM,
    { aggregateId?: never }
  >,
) {
  if (!isServiceContractDefinition(definition)) {
    throw new Error('A canonical service contract definition is required');
  }
  return readConstructedContract<
    IServiceContractRelease<
      IAgentContractRelease<
        NAME,
        RESOURCE,
        VERSION,
        MODELS,
        FAILURE,
        RESULT_SCHEMA,
        GUARD_REQUIREMENTS,
        OPERATIONS,
        PROGRAM,
        { aggregateId?: never }
      >
    >
  >(constructAgentContractRelease(definition, props));
}
