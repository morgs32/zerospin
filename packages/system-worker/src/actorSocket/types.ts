import type {
  IAggregateHistoryEntry,
  IHistoryRequest,
  IHistorySubscription,
  IServiceHistoryEntry,
} from '@zerospin/core/commandHistory/CommandHistorySchema';
import type { ActorFactsSchema } from '@zerospin/core/contracts/CommandSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import type * as Effect from 'effect/Effect';
import type { Server, WSMessage } from 'partyserver';

import type { IActorRow } from '../actorVersionHistory/actorRows.js';
import type { IRepoAlarms } from '../makeDORepo/makeRepoAlarms.js';
import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import type { IActorInitializationStatus } from '../projection/makeActorEnrollment.js';
import type { ISessionAdmission } from '../SystemRepo/sessionWebSocketTickets/SessionAdmissionSchema.js';

export type IAdmission = {
  ownerVersion: number;
  actorVersion: number;
  sessionName: string;
  issuedNodeId: string | null;
  claims: typeof ActorFactsSchema.Type;
};
export type ILock = {
  modelNames: readonly string[];
  contractVersions: Readonly<Record<string, number>>;
};
type IBound = IAdmission & { binding: string };
export type ILive = IBound & {
  phase: 'live';
  nodeId: string;
  deliveredThrough: number;
  historyDeliveredThrough: number | null;
  admissionPushIndex: number | null;
};
export type IReplaying = IBound & {
  phase: 'replaying';
  nodeId: string;
  historyDeliveredThrough?: number | null;
};
export type IState =
  | ILive
  | IReplaying
  | (IBound & { phase: 'initializing' | 'awaiting-resume' });
export type IResume = {
  type: 'resume';
  nodeId: string;
  ownerIndex: number;
  dispositionChainHash: string;
  outcomeIndex: number;
};
export type IPush<P> = { type: 'push'; command: P; pushIndex: number };
export type IOperation<A> = Effect.Effect<A, unknown>;
type IHead = { ownerIndex: number; dispositionChainHash: string };
type IOwner<K> = {
  sourceKey: K;
  nodeId: string;
  sessionName: string;
  throughIndex: number;
};
export type IHistory<K, C> = {
  readHead: (key: K) => IHead | undefined;
  readTip: () => number;
  readPage: (input: IHistoryRequest) => IOperation<{
    commands: readonly (IAggregateHistoryEntry | IServiceHistoryEntry)[];
  }>;
  getCheckpoint: (input: { sourceKey: K; index: number }) => IOperation<IHead>;
  getResolvedThrough: (input: IOwner<K>) => IOperation<number>;
  readResolutions: (
    input: IOwner<K> & { afterPushIndex: number; limit: number },
  ) => IOperation<readonly C[]>;
  readExposedCommands: (input: {
    sourceKey: K;
    afterIndex: number;
    throughIndex: number;
    limit: number;
  }) => IOperation<readonly C[]>;
};
export type IDelivery<K, C> = {
  connection: {
    readonly state: IState | null;
    send(data: string): void;
    setState(state: IState): void;
  };
  lock: ILock;
  sourceKey: K;
  history: IHistory<K, C>;
  deliverOriginalHistory?: boolean;
  toRow: (command: C) => IActorRow;
  indexField: 'aggregateIndex' | 'serviceIndex';
  authorize: () => IOperation<unknown>;
  isCurrent: () => boolean;
  close: (code: number, reason: string) => void;
  commitWithRecovery: IRepoAlarms<never>['commitWithRecovery'];
};
export type ISocketOptions<K, C, P> = {
  db: IDb;
  history: IHistory<K, C>;
  deliverOriginalHistory?: boolean;
  getConnection: Server['getConnection'];
  getConnections: Server['getConnections'];
  alarms: Pick<IRepoAlarms<never>, 'commitWithRecovery' | 'start' | 'attach'>;
  recovery: Pick<IRecoveryRegistry<never>, 'register'>;
  indexField: 'aggregateIndex' | 'serviceIndex';
  toRow: (command: C) => IActorRow;
  admit: (
    ticket: ISessionAdmission,
  ) => { admission: IAdmission; lock: ILock } | null;
  sourceKey: (versions: Pick<IAdmission, 'ownerVersion' | 'actorVersion'>) => K;
  hasMembershipProjection: (key: K) => boolean;
  setSessionDemand: (
    key: K,
    connectionId: string,
    wanted: boolean,
  ) => IOperation<void>;
  status: (key: K) => IOperation<IActorInitializationStatus>;
  authorize: (key: K, state: IAdmission) => IOperation<unknown>;
  register: (key: K, state: IReplaying) => IOperation<boolean>;
  decode: (
    message: WSMessage,
  ) => IResume | IPush<P> | IHistorySubscription | null;
  push: (key: K, state: ILive, lock: ILock, command: P) => IOperation<unknown>;
};
