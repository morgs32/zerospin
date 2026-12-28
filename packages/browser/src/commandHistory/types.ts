import type {
  IAggregateHistoryEntry,
  IHistoryRequest,
  IServiceHistoryEntry,
} from '@zerospin/core/commandHistory/CommandHistorySchema';
import type { ICommandHistoryEntry } from '@zerospin/core/commandHistory/types';
import type { ISqliteDrizzleDb } from '@zerospin/core/drizzle/types';

export type IHistoryPage<ROW = IAggregateHistoryEntry | IServiceHistoryEntry> =
  {
    readonly commands: readonly ROW[];
    readonly hasOlder: boolean;
    readonly originals?: readonly ICommandHistoryEntry[];
  };

export type IHistoryConnection = {
  subscribeHistory?(
    through: number,
    limit: number,
    deliver: (row: IHistoryPage['commands'][number]) => void,
    failed: (error: unknown) => void,
  ): () => void;
  readHistoryPage(
    request: IHistoryRequest,
    cached: boolean,
  ): Promise<IHistoryPage<
    IHistoryPage['commands'][number] | ICommandHistoryEntry
  > | null>;
  readHistorySubmissions(): Promise<readonly ICommandHistoryEntry[]>;
};

export type IHistoryStore = {
  getState(): {
    status: string;
    initialized: { db: ISqliteDrizzleDb; sessionId: string } | null;
    nodeState?: {
      nodeId: string;
      nodeIndex: number;
      authentication: string;
      blockedWork: boolean;
    } | null;
  };
  subscribe(listener: () => void): () => void;
};
