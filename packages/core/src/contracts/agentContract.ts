import type { IFrameworkError } from '@zerospin/error';
import { primitives, type ITypeError } from '@zerospin/shapes';
import type { Effect, Schema } from 'effect';

import type { ModelIdentitySchema } from '../models/defineModel.ts';
import { modelId } from '../models/modelId.ts';

import type { IFailures, IFailureType } from './failures.ts';
import type { IResultSchemaType } from './make/constructContractRelease.ts';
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

// Check each possible codec separately. A single union codec accepts either value.
type IAcceptsAgentResult<RESULT_SCHEMA, SUCCESS> = RESULT_SCHEMA extends unknown
  ? [SUCCESS] extends [IResultSchemaType<RESULT_SCHEMA>]
    ? true
    : false
  : never;

type IAgentProgramRequirement<DEFAULT_SUCCESS, RESULT_SCHEMA, CALLBACK> =
  IAcceptsAgentResult<RESULT_SCHEMA, DEFAULT_SUCCESS> extends true
    ? { program?: CALLBACK }
    : { program: CALLBACK };

export type IAgentContractBehavior<
  RESOURCE extends IAgentResource,
  MODELS extends IReadProjections,
  FAILURE extends IFailures,
  RESULT_SCHEMA extends Schema.Codec<unknown, unknown> | undefined,
  GUARD_REQUIREMENTS,
  OPERATIONS extends IOperationDefinitions,
  PROGRAM extends Effect.Effect<unknown, IContractFailure, unknown>,
  SCOPE,
  DEFAULT_SUCCESS = void,
  FAILURE_CHANGES = FAILURE,
  INPUT = IContractInput<
    IAgentPayload<RESOURCE>,
    IProjectedReadModels<MODELS>,
    [FAILURE] extends [never] ? Record<never, never> : FAILURE,
    null,
    SCOPE
  > & { readonly kind: 'agent' },
> = {
  payload?: never;
  claims?: never;
  up?: never;
  down?: never;
  failures?: FAILURE_CHANGES;
  result?: RESULT_SCHEMA;
  guard?: (
    input: NoInfer<INPUT>,
  ) => Effect.Effect<void, NoInfer<IAgentFailure<FAILURE>>, GUARD_REQUIREMENTS>;
} & IAgentProgramRequirement<
  DEFAULT_SUCCESS,
  RESULT_SCHEMA,
  (
    input: IContractProgramInput<NoInfer<INPUT>, NoInfer<OPERATIONS>>,
  ) => PROGRAM &
    NoInfer<
      (IAcceptsAgentResult<RESULT_SCHEMA, Effect.Success<PROGRAM>> extends true
        ? unknown
        : ITypeError<'Agent program result must match its declared result codec'>) &
        Effect.Effect<unknown, IAgentFailure<FAILURE>, unknown>
    >
>;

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
  // A surrounding owner inventory must not widen the default void program.
  NoInfer<PROGRAM>,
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
