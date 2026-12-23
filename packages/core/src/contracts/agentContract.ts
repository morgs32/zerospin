import type { IFrameworkError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import type { Effect, Schema } from 'effect';

import type { ModelIdentitySchema } from '../models/defineModel.ts';
import { modelId } from '../models/modelId.ts';

import type { IFailures, IFailureType } from './failures.ts';
import type {
  IResultSchemaType,
  IValidProgramOutput,
} from './make/constructContractRelease.ts';
import type { IOperationDefinitions } from './operationDefinition.ts';
import type {
  IProjectedReadModels,
  IReadProjections,
} from './readProjection.ts';
import type {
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
type IAgentFailure<FAILURE extends IFailures> =
  | IFrameworkError
  | Extract<IFailureType<FAILURE>, { readonly scope: 'contract' }>;

export type IAgentContractBehavior<
  RESOURCE extends IAgentResource,
  MODELS extends IReadProjections,
  FAILURE extends IFailures,
  RESULT_SCHEMA extends Schema.Codec<unknown, unknown> | undefined,
  GUARD_REQUIREMENTS,
  OPERATIONS extends IOperationDefinitions,
  PROGRAM extends Effect.Effect<unknown, IContractFailure, unknown>,
  SCOPE,
  INPUT = IContractInput<
    IAgentPayload<RESOURCE>,
    IProjectedReadModels<MODELS>,
    FAILURE,
    null,
    SCOPE
  > & { readonly kind: 'agent' },
> = {
  payload?: never;
  claims?: never;
  up?: never;
  down?: never;
  failures?: FAILURE;
  result?: RESULT_SCHEMA;
  guard?: (
    input: NoInfer<INPUT>,
  ) => Effect.Effect<void, NoInfer<IAgentFailure<FAILURE>>, GUARD_REQUIREMENTS>;
  program?: (
    input: IContractProgramInput<NoInfer<INPUT>, NoInfer<OPERATIONS>>,
  ) => PROGRAM &
    NoInfer<
      IValidProgramOutput<PROGRAM, RESULT_SCHEMA> &
        Effect.Effect<unknown, IAgentFailure<FAILURE>, unknown>
    >;
};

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
  PROGRAM,
  | Effect.Services<PROGRAM>
  | GUARD_REQUIREMENTS
  | (PREVIOUS extends IContractRelease
      ? IInferContractExecutionRequirements<PREVIOUS>
      : never),
  FAILURE,
  Record<VERSION, FAILURE> &
    (PREVIOUS extends IContractRelease
      ? NonNullable<PREVIOUS['__failures']>
      : {}),
  never,
  GUARD_REQUIREMENTS,
  SCOPE,
  OPERATIONS,
  RESOURCE
> & {
  readonly external?: never;
  readonly agentResource: RESOURCE;
};
