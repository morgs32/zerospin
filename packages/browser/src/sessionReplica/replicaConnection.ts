import type { IAggregateNodeSnapshot } from '@zerospin/core/AggregateNode/AggregateNode';
import type { IAggregateNodeCommand } from '@zerospin/core/AggregateNode/types';
import type {
  IAggregateNodeDelivery,
  IServiceNodeDelivery,
} from '@zerospin/core/Node/types';
import type { IServiceNodeSnapshot } from '@zerospin/core/ServiceNode/ServiceNode';
import type { IServiceNodeCommand } from '@zerospin/core/ServiceNode/types';

import type { IStagedCommandAttachment } from '../outbox/makeSessionCommandHandoff.ts';
import type { ITabJournalSnapshot } from '../stagedCommandJournal/tabJournal.ts';

export type IAggregateReplicaConnection = {
  journalIdentityKey?(): string | undefined;
  stagedCommandAttachment(
    nodeId: string,
  ): IStagedCommandAttachment<IAggregateNodeCommand> | null;
};
export type IServiceReplicaConnection = {
  journalIdentityKey?(): string | undefined;
  stagedCommandAttachment(
    nodeId: string,
  ): IStagedCommandAttachment<IServiceNodeCommand> | null;
};
export type IAggregateReplica = {
  pendingCommands(
    journal?: ITabJournalSnapshot<IAggregateNodeCommand>,
  ): readonly IAggregateNodeCommand[];
  beginAttachment(): void;
  view(delivery: IAggregateNodeDelivery): void | 'gap';
  reset(options?: { preservePending?: boolean }): Promise<void>;
  recoveryWarning(failure: { error: unknown }): void;
  state(state: IAggregateNodeSnapshot['state']): void;
  attachmentReady(): void;
  connectionFailed(failure: { error: unknown }): void;
};
export type IServiceReplica = {
  pendingCommands(
    journal?: ITabJournalSnapshot<IServiceNodeCommand>,
  ): readonly IServiceNodeCommand[];
  beginAttachment(): void;
  view(delivery: IServiceNodeDelivery): void | 'gap';
  reset(options?: { preservePending?: boolean }): Promise<void>;
  recoveryWarning(failure: { error: unknown }): void;
  state(state: IServiceNodeSnapshot['state']): void;
  attachmentReady(): void;
  connectionFailed(failure: { error: unknown }): void;
};
