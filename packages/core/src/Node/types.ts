import type { IAggregateNodeSnapshot } from '../AggregateNode/AggregateNode.ts';
import type { IAggregateNodeCommand } from '../AggregateNode/types.ts';
import type { INodeState } from '../aggregateSession/NodeState.ts';
import type { IActorDelta, ISessionId } from '../aggregateSession/types.ts';
import type { IModelDeclarations } from '../models/selectionModels.ts';
import type { IServiceNodeSnapshot } from '../ServiceNode/ServiceNode.ts';
import type { IServiceNodeCommand } from '../ServiceNode/types.ts';

export type INodeSessionModels = Pick<
  IModelDeclarations,
  'models' | 'aggregateModels' | 'serviceModels'
>;

export type INodeStatus = { readonly admissionBlocked?: boolean } & Required<
  Pick<
    INodeState,
    | 'localAvailability'
    | 'authentication'
    | 'synchronization'
    | 'blockedWork'
    | 'admissionRejection'
    | 'failure'
  >
>;

export type IAggregateNodeStream = {
  snapshot: IAggregateNodeSnapshot;
  command: IAggregateNodeCommand;
};
export type IServiceNodeStream = {
  snapshot: IServiceNodeSnapshot;
  command: IServiceNodeCommand;
};
export type INodeStream = IAggregateNodeStream | IServiceNodeStream;

// Each snapshot pairs its domain identity and checkpoint with the producer's progress.
type INodeProgress<STREAM extends INodeStream> = Pick<
  STREAM['snapshot'],
  'identity' | 'state' | 'metadata' | 'nodeIndex' | 'pushIndex' | 'outcomeIndex'
>;

export type INodeEvidence<STREAM extends INodeStream> =
  STREAM['snapshot']['commandCoverage'][number];

type INodeChange<STREAM extends INodeStream> = INodeProgress<STREAM> &
  Readonly<{
    afterNodeIndex: number;
    delta: IActorDelta;
  }>;

// Only the Node sees full originals. A retry can supply evidence with afterNodeIndex === nodeIndex.
export type INodePublication<STREAM extends INodeStream> =
  INodeChange<STREAM> & {
    readonly evidence: readonly {
      original: Extract<STREAM['command'], { nodeId: string }>;
      resolution: INodeEvidence<STREAM>['resolution'];
    }[];
  };

export type INodeDelta<STREAM extends INodeStream> = INodeChange<STREAM> & {
  readonly commandCoverage: readonly INodeEvidence<STREAM>[];
};

export type INodeDelivery<STREAM extends INodeStream> =
  | (INodeProgress<STREAM> & {
      readonly _tag: 'Snapshot';
      readonly generation: number;
      readonly resources: STREAM['snapshot']['resources'];
      readonly commandCoverage: readonly INodeEvidence<STREAM>[];
    })
  | (INodeDelta<STREAM> & {
      readonly _tag: 'Delta';
      readonly generation: number;
    });

export type IAggregateNodeDelivery = INodeDelivery<IAggregateNodeStream>;
export type IServiceNodeDelivery = INodeDelivery<IServiceNodeStream>;

// A local attachment observes failures after its first snapshot through closed.
export type INodeSubscriptionEnd =
  | { readonly _tag: 'Detached' }
  | { readonly _tag: 'Failed'; readonly cause: unknown };

export type INodeSubscriber<STREAM extends INodeStream> = {
  sessionId: ISessionId;
  // Local hosts with a separate submission channel must track their Session's
  // originals even when a peer delivers them. Never forward this input to a sink.
  trackOwnCommand?(command: STREAM['command']): void;
  // Read local outstanding originals, including validated journal interests, through installation of their finals.
  requests(): readonly STREAM['command'][];
  // Resolve after atomic installation. Return 'gap' only when a fresh snapshot is needed.
  view(delivery: INodeDelivery<STREAM>): Promise<void | 'gap'>;
  reset?(options: {
    preservePending: boolean;
    generation: number;
  }): Promise<void>;
};
