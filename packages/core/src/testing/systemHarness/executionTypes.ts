import type { Schema, Semaphore } from 'effect';

import type { IAnyAggregateRelease } from '../../aggregate/types.ts';
import type { IExternalOperationPosition } from '../../contracts/CommandSchema.ts';
import type { IExternalContractDefinition } from '../../contracts/externalContract.ts';
import type { IRecordedCommand } from '../../contracts/RecordedCommandSchema.ts';
import type {
  IAnyOperation,
  ICommand,
  ICommandAdmissionInput,
  IContractRelease,
} from '../../contracts/types.ts';
import type { IDb } from '../../drizzle/types.ts';
import type { IAnyServiceRelease } from '../../service/types.ts';

import type { ISystemHarnessCommand } from './types.ts';

export type IHarnessOwner =
  | Readonly<{
      kind: 'aggregate';
      release: IAnyAggregateRelease;
      aggregateId: string;
    }>
  | Readonly<{
      kind: 'service';
      release: IAnyServiceRelease;
    }>;

export type IHarnessStore = IHarnessOwner &
  Readonly<{ db: IDb; chainAddress: string }>;

export type IHarnessOwnerStore = IHarnessStore &
  Readonly<{
    execution: Semaphore.Semaphore;
    agentProgress: Map<string, { admitted: number; enqueued: number }>;
  }>;

export type IHarnessWork =
  | {
      readonly kind: 'command';
      readonly operationIndex: number;
      destinationId?: ICommand['id'];
      continuationId?: ICommand['id'];
      readonly command: IRecordedCommand;
      readonly store: IHarnessStore;
    }
  | Readonly<{
      kind: 'external';
      store: IHarnessStore;
      contract: IContractRelease & {
        readonly external: IExternalContractDefinition;
      };
      payload: typeof Schema.Json.Type;
      externalOrigin: IExternalOperationPosition;
    }>;

export type IQueuedHarnessWork =
  | (IHarnessWork & { sourceIndex: number })
  | {
      readonly kind: 'agent';
      readonly command: ICommandAdmissionInput<
        Extract<ISystemHarnessCommand, { kind: 'agent' }>
      >;
      id?: ICommand['id'];
    };

export type IPreparedHarnessOutput = Readonly<{
  modelOperations: readonly Readonly<{
    operation: IAnyOperation;
    operationIndex: number;
  }>[];
  work: readonly IHarnessWork[];
}>;
