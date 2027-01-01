import type { IInferDecodedRow } from '@zerospin/shapes';
import type * as Effect from 'effect/Effect';

import type { IEvaluatedAggregateCommand } from '../contracts/evaluatedAggregateCommand.ts';
import type { IEvaluatedServiceCommand } from '../contracts/evaluatedServiceCommand.ts';
import type { IContractReadDb } from '../contracts/make/makeContractReadDb.ts';
import type {
  ILocalOperations,
  IRecordingOperations,
  IRecordsOperation,
} from '../contracts/operationDefinition.ts';
import type { IIdentityShape } from '../identity/makeIdentity.ts';
import type { IAnyModels, IInferCommandPayload } from '../models/types.ts';

import type { IAccessSchema, IActorContracts } from './types.ts';

export type IActorEvaluation<K> = K extends 'aggregate'
  ? IEvaluatedAggregateCommand
  : IEvaluatedServiceCommand;

export type IEvaluatedCommandHook<
  K,
  MODELS extends IAnyModels,
  IDENTITY extends IIdentityShape,
  ACCESS,
  OPERATIONS extends ILocalOperations,
  SCHEDULES extends IActorContracts<K>,
> = (props: {
  command: IActorEvaluation<K>;
  identity: IInferDecodedRow<IDENTITY>;
  access: ACCESS extends IAccessSchema
    ? ACCESS['Type']
    : Readonly<Record<string, never>>;
  db: IContractReadDb<MODELS>;
  operations: IRecordingOperations<OPERATIONS>;
  scheduleCommand: <C extends SCHEDULES[keyof SCHEDULES]>(
    contract: C,
    request: {
      key: string;
      at: number;
      payload: IInferCommandPayload<NoInfer<C['payload']>>;
    },
  ) => Effect.Effect<void, never, IRecordsOperation>;
  cancelScheduledCommand: (
    key: string,
  ) => Effect.Effect<void, never, IRecordsOperation>;
}) => Effect.Effect<void, unknown, IRecordsOperation>;

export type IActorActivity<
  K,
  DB extends IAnyModels,
  IDENTITY extends IIdentityShape,
  ACCESS,
  OWNED extends IAnyModels,
  OPERATIONS extends ILocalOperations,
  SCHEDULES extends IActorContracts<K>,
> = {
  ownedModels?: OWNED;
  scheduledContracts?: SCHEDULES;
  operations?: OPERATIONS & {
    [P in keyof OPERATIONS]: OPERATIONS[P]['model'] extends OWNED[keyof OWNED]
      ? OPERATIONS[P]
      : never;
  };
  onEvaluatedCommand?: IEvaluatedCommandHook<
    K,
    DB,
    IDENTITY,
    ACCESS,
    OPERATIONS,
    NoInfer<SCHEDULES>
  >;
};
