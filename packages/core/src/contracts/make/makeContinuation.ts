import '@zerospin/server-only';
import type { IFrameworkError } from '@zerospin/error';
import type { Effect, Schema } from 'effect';

import type {
  IContinuationBinding,
  IContinuationInput,
  IContinuationSource,
} from '../continuation.ts';
import type { IAggregateExternalContractDefinition } from '../defineAggregateExternalContract.ts';
import type { IServiceExternalContractDefinition } from '../defineServiceExternalContract.ts';
import type {
  IAggregateContractDefinition,
  IContractDefinition,
} from '../definition.ts';
import type { IFailures, IFailureType } from '../failures.ts';
import type {
  ILocalOperations,
  IProgramServices,
} from '../operationDefinition.ts';
import type {
  IAssertReadProjections,
  IProjectedReadModels,
  IReadProjections,
} from '../readProjection.ts';
import type {
  IAggregateContractRelease,
  ICommand,
  IContractInput,
  IContractProgramInput,
  IContractRelease,
  IKnownCommand,
  IServiceContractRelease,
} from '../types.ts';

import { constructContinuation } from './constructContractRelease.ts';

type IRelease<
  DEFINITION,
  CONTRACT extends IContractRelease,
> = DEFINITION extends IAggregateContractDefinition
  ? IAggregateContractRelease<CONTRACT>
  : IServiceContractRelease<CONTRACT>;

type IScope<DEFINITION> = DEFINITION extends IAggregateContractDefinition
  ? { aggregateId: string }
  : { aggregateId?: never };

/** A private program can only record local model operations on the emitting release. */
export function makeContinuation<
  const DEFINITION extends IContractDefinition,
  const VERSION extends number,
  const SOURCE extends IContinuationSource &
    (DEFINITION extends IAggregateContractDefinition
      ? IContractRelease | IAggregateExternalContractDefinition
      : IContractRelease | IServiceExternalContractDefinition),
  const MODELS extends IReadProjections,
  const OPERATIONS extends ILocalOperations,
  const FAILURE extends IFailures = Record<never, never>,
  PROGRAM extends Effect.Effect<
    void,
    | IFrameworkError
    | NoInfer<Extract<IFailureType<FAILURE>, { readonly scope: 'contract' }>>,
    unknown
  > = Effect.Effect<void>,
>(props: {
  definition: DEFINITION;
  version: VERSION;
  continues: SOURCE;
  models: MODELS & IAssertReadProjections<NoInfer<MODELS>>;
  operations: OPERATIONS;
  failures?: FAILURE;
  program: (
    input: IContractProgramInput<
      Omit<
        IContractInput<
          {},
          IProjectedReadModels<MODELS>,
          [FAILURE] extends [never] ? Record<never, never> : NoInfer<FAILURE>,
          IScope<DEFINITION>
        >,
        'payload'
      > &
        IContinuationInput<NoInfer<SOURCE>> &
        Readonly<{ commandId: ICommand['id'] }>,
      NoInfer<OPERATIONS>
    >,
  ) => PROGRAM;
}): IRelease<
  DEFINITION,
  IContractRelease<
    DEFINITION['name'],
    {},
    VERSION,
    void,
    Record<VERSION, {}>,
    MODELS,
    PROGRAM,
    IProgramServices<PROGRAM>,
    FAILURE,
    Record<VERSION, FAILURE>,
    never,
    IScope<DEFINITION>,
    OPERATIONS,
    undefined
  > & {
    readonly knownCommandSchema: Schema.Codec<
      Omit<
        IKnownCommand<Record<VERSION, {}>, DEFINITION['name']>,
        'payload'
      > & {
        readonly payload: IContinuationInput<SOURCE>;
      },
      unknown
    >;
  } & IContinuationBinding<SOURCE>
>;
export function makeContinuation(props: unknown): unknown {
  return constructContinuation(props);
}
