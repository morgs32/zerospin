import type { AggregateNode } from '@zerospin/core/AggregateNode/AggregateNode';
import type { INodeRetention } from '@zerospin/core/Node/NodeCommandCoverage';
import type { INodeStream } from '@zerospin/core/Node/types';
import type { ServiceNode } from '@zerospin/core/ServiceNode/ServiceNode';

type INode = AggregateNode | ServiceNode;
type IFinal = Parameters<INode['receiveCommand']>[number];

/** The shared cases call each real Node with the inputs from its own table row. */
export type IRecoveryNode = Pick<
  INode,
  'db' | 'admitted' | 'status' | 'close' | 'initializeConnectedStorage'
> & {
  accept(command: INodeStream['command']): Promise<INodeRetention>;
  snapshot(options?: {
    pendingCommands?: readonly INodeStream['command'][];
    authoritative?: boolean;
  }): Promise<INodeStream['snapshot']>;
  receiveCommand(...commands: IFinal[]): Promise<void>;
};
