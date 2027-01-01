import type { AggregateNode } from '@zerospin/core/AggregateNode/AggregateNode';
import type { INodeRetention } from '@zerospin/core/Node/NodeCommandCoverage';
import type { INodeStream } from '@zerospin/core/Node/types';
import type { ServiceNode } from '@zerospin/core/ServiceNode/ServiceNode';

type INode = AggregateNode | ServiceNode;

/** The shared cases call each real Node with the inputs from its own table row. */
export type IRecoveryNode = Pick<
  INode,
  'db' | 'admitted' | 'status' | 'close'
> & {
  accept(command: INodeStream['command']): Promise<INodeRetention>;
  snapshot(options?: {
    pendingCommands?: readonly INodeStream['command'][];
    authoritative?: boolean;
  }): Promise<INodeStream['snapshot']>;
};
