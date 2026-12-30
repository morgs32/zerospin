import { primitives } from '@zerospin/shapes';
import type { Effect, Schema } from 'effect';

import type { ModelIdentitySchema } from '../models/defineModel.ts';
import { modelId } from '../models/modelId.ts';

import type { IFailures } from './failures.ts';
import type {
  IDeclaredContractFailure,
  IRequireProgram,
  IResultSchemaType,
  IValidProgramOutput,
} from './make/contractBehavior.ts';
import type {
  IOperationDefinitions,
  IProgramServices,
} from './operationDefinition.ts';
import type {
  IProjectedReadModels,
  IReadProjections,
} from './readProjection.ts';
import type {
  IContractCallbackTypes,
  IContractFailure,
  IContractInput,
  IContractProgramInput,
  IContractRelease,
  IInferContractExecutionRequirements,
} from './types.ts';

export type IAgentResource = typeof ModelIdentitySchema.Type;

export function agentContractPayload<const RESOURCE extends IAgentResource>(
  resource: RESOURCE,
) {
  return {
    resourceId: modelId({ model: resource }),
    dueAt: primitives.integer(),
  };
}

type IAgentPayload<RESOURCE extends IAgentResource> = Readonly<
  ReturnType<typeof agentContractPayload<RESOURCE>>
>;
export type IAgentContractInput<
  RESOURCE extends IAgentResource,
  MODELS extends IReadProjections,
  FAILURE extends IFailures,
  SCOPE,
> = IContractInput<
  IAgentPayload<RESOURCE>,
  IProjectedReadModels<MODELS>,
  [FAILURE] extends [never] ? Record<never, never> : FAILURE,
  SCOPE
>;

export type IAgentContractBehavior<
  RESOURCE extends IAgentResource,
  MODELS extends IReadProjections,
  FAILURE extends IFailures,
  RESULT_SCHEMA extends Schema.Codec<unknown, unknown> | undefined,
  GUARD extends Effect.Effect<void, IContractFailure, unknown>,
  OPERATIONS extends IOperationDefinitions,
  PROGRAM extends Effect.Effect<unknown, IContractFailure, unknown>,
  SCOPE,
  EFFECTIVE_RESULT_SCHEMA,
  DEFAULT_SUCCESS = void,
  FAILURE_CHANGES = FAILURE,
  INPUT = IAgentContractInput<RESOURCE, MODELS, FAILURE, SCOPE>,
> = {
  payload?: never;
  up?: never;
  down?: never;
  failures?: FAILURE_CHANGES;
  result?: RESULT_SCHEMA;
  guard?: (
    input: NoInfer<INPUT>,
  ) => GUARD &
    NoInfer<Effect.Effect<void, IDeclaredContractFailure<FAILURE>, unknown>>;
  program?: (
    input: IContractProgramInput<NoInfer<INPUT>, NoInfer<OPERATIONS>>,
  ) => PROGRAM &
    NoInfer<
      IValidProgramOutput<PROGRAM, EFFECTIVE_RESULT_SCHEMA> &
        Effect.Effect<unknown, IDeclaredContractFailure<FAILURE>, unknown>
    >;
} & NoInfer<IRequireProgram<EFFECTIVE_RESULT_SCHEMA, DEFAULT_SUCCESS>>;

export type IAgentContractRelease<
  NAME extends string,
  RESOURCE extends IAgentResource,
  VERSION extends number,
  MODELS extends IReadProjections,
  FAILURE extends IFailures,
  RESULT_SCHEMA extends Schema.Codec<unknown, unknown> | undefined,
  GUARD_REQUIREMENTS,
  OPERATIONS extends IOperationDefinitions,
  PROGRAM extends Effect.Effect<unknown, IContractFailure, unknown>,
  SCOPE,
  PREVIOUS extends IContractRelease | undefined = undefined,
  CALLBACK_TYPES extends IContractCallbackTypes = IContractCallbackTypes,
> = IContractRelease<
  NAME,
  IAgentPayload<RESOURCE>,
  VERSION,
  IResultSchemaType<RESULT_SCHEMA>,
  Record<VERSION, IAgentPayload<RESOURCE>> &
    (PREVIOUS extends IContractRelease
      ? NonNullable<PREVIOUS['__payloads']>
      : {}),
  MODELS,
  // A surrounding owner inventory must not widen the default void program.
  NoInfer<PROGRAM>,
  | IProgramServices<PROGRAM>
  | GUARD_REQUIREMENTS
  | (PREVIOUS extends IContractRelease
      ? IInferContractExecutionRequirements<PREVIOUS>
      : never),
  FAILURE,
  Record<VERSION, FAILURE> &
    (PREVIOUS extends IContractRelease
      ? NonNullable<PREVIOUS['__failures']>
      : {}),
  GUARD_REQUIREMENTS,
  SCOPE,
  OPERATIONS,
  RESOURCE,
  CALLBACK_TYPES
> & {
  readonly external?: never;
  readonly agentResource: RESOURCE;
};
