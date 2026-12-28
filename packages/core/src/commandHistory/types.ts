import type { PublicFailureSchema } from '@zerospin/error';

import type { StagingOutcomeSchema } from '../contracts/StagingOutcomeSchema.ts';

import type { HistoryExecutionOutcomeSchema } from './CommandHistorySchema.ts';

export type ISubmissionOutcome =
  | {
      readonly phase: 'admission';
      readonly _tag: 'Failure';
      readonly failure: typeof PublicFailureSchema.Type;
    }
  | typeof HistoryExecutionOutcomeSchema.Type;

export type ICommandHistoryEntry = Readonly<{
  id: string | null;
  commandName: string;
  contractVersion: number;
  payload: unknown;
  actorName: string;
  actorVersion: number;
  aggregateVersion?: number;
  serviceVersion?: number;
  sessionId: string | null;
  sessionIndex: number | null;
  actorCommandIndex: number | null;
  aggregateIndex?: number | null;
  serviceIndex?: number | null;
  stagingOutcome: typeof StagingOutcomeSchema.Type | null;
  outcome: ISubmissionOutcome | null;
}>;

export type ICommandHistorySnapshot = Readonly<{
  data: readonly ICommandHistoryEntry[];
  hasOlder: boolean;
  loading: boolean;
  error: Error | null;
}>;
export type ICommandHistory = {
  open(props: { limit: number }): {
    getSnapshot(): ICommandHistorySnapshot;
    subscribe(listener: () => void): () => void;
    loadOlder(): void;
  };
};
export type ICommandHistorySession = {
  readonly commandHistory?: ICommandHistory | undefined;
};
