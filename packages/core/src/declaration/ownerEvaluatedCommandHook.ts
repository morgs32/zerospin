import type { IZerospinError } from '@zerospin/error';
import type * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IActorEvaluation } from '../actor/evaluatedCommandHook.ts';
import type { encodePayload } from '../contracts/encodePayload.ts';
import type { IContractReadDb } from '../contracts/make/makeContractReadDb.ts';
import type {
  IAggregateContracts,
  IAnyContracts,
  IServiceContracts,
} from '../contracts/types.ts';
import type { IAnyModels, IInferCommandPayload } from '../models/types.ts';

export type IOwnerEvaluatedCommandHook<
  K extends 'aggregate' | 'service',
  MODELS extends IAnyModels = IAnyModels,
  CONTRACTS extends IAnyContracts = K extends 'aggregate'
    ? IAggregateContracts
    : IServiceContracts,
> = (
  props: {
    command: IActorEvaluation<K>;
    db: IContractReadDb<MODELS>;
    scheduleCommand: <C extends CONTRACTS[keyof CONTRACTS]>(
      contract: C,
      request: {
        key: string;
        at: number;
        payload: IInferCommandPayload<NoInfer<C['payload']>>;
      },
    ) => Effect.Effect<
      void,
      | IZerospinError<'command-schedule-invalid'>
      | Effect.Error<ReturnType<typeof encodePayload>>
    >;
    cancelScheduledCommand: (
      key: string,
    ) => Effect.Effect<void, IZerospinError<'command-schedule-invalid'>>;
  } & (K extends 'aggregate' ? { aggregateId: string } : unknown),
) => Effect.Effect<void, unknown>;

export type IOwnerScheduleDeclarations<
  K extends 'aggregate' | 'service',
  CONTRACTS extends IAnyContracts,
> = keyof CONTRACTS extends never
  ? unknown
  : {
      readonly scheduledContracts: Readonly<CONTRACTS>;
      readonly onEvaluatedCommand: IOwnerEvaluatedCommandHook<K>;
    };

export const OwnerEvaluatedCommandHookSchema = Schema.declare(
  (value: unknown): value is (...args: never[]) => unknown =>
    typeof value === 'function',
);
