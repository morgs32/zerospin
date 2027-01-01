import type { Schema, Semaphore } from 'effect';

import type { IAnyAggregateRelease } from '../../aggregate/types.ts';
import type { IActorDelta } from '../../aggregateSession/types.ts';
import type {
  CommandSchema,
  IExternalOperationPosition,
} from '../../contracts/CommandSchema.ts';
import type { IContinuationReference } from '../../contracts/ContractOperationsSchema.ts';
import type { IExternalContractDefinition } from '../../contracts/externalContract.ts';
import type { IRecordedCommand } from '../../contracts/RecordedCommandSchema.ts';
import type {
  IAnyOperation,
  ICommand,
  ICommandAdmissionInput,
  IContractRelease,
  IEncodedCommand,
} from '../../contracts/types.ts';
import type { IDb } from '../../drizzle/types.ts';
import type { ISelectionBinding } from '../../models/selectionBinding.ts';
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

export type IHarnessSubscription = {
  binding: ISelectionBinding;
  acknowledgedIndex: number | null;
};

export type IHarnessStore = IHarnessOwner &
  Readonly<{
    db: IDb;
    chainAddress: string;
    subscriptions: readonly IHarnessSubscription[];
  }>;

export type IHarnessOwnerStore = IHarnessStore &
  Readonly<{
    subscriptions: IHarnessSubscription[];
    execution: Semaphore.Semaphore;
    publication: Semaphore.Semaphore;
  }>;

export type IHarnessContinuation = IEncodedCommand<
  Extract<typeof CommandSchema.Type, { origin: 'continuation' }>
>;

export type IHarnessWork =
  | {
      readonly kind: 'selection';
      readonly store: IHarnessStore;
      readonly subscription: IHarnessSubscription;
      readonly delivery:
        | { readonly _tag: 'Changes'; readonly changes: IActorDelta }
        | { readonly _tag: 'End' };
    }
  | {
      readonly kind: 'command';
      readonly operationIndex: number;
      readonly continuation?: IContinuationReference;
      readonly command: IRecordedCommand;
      readonly store: IHarnessStore;
    }
  | {
      readonly kind: 'external';
      readonly store: IHarnessStore;
      readonly contract: IContractRelease & {
        readonly external: IExternalContractDefinition;
      };
      readonly payload: typeof Schema.Json.Type;
      readonly continuation?: IContinuationReference;
      readonly externalOrigin: IExternalOperationPosition;
    };

export type IQueuedHarnessWork =
  | (IHarnessWork & { sourceIndex: number })
  | {
      readonly kind: 'scheduled';
      readonly command: IEncodedCommand<
        ICommandAdmissionInput<
          Extract<
            ISystemHarnessCommand,
            { origin: 'scheduled'; schedule: unknown }
          >
        >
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
