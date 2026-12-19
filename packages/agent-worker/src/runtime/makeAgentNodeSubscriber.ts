import { makeZerospinError } from '@zerospin/error';
import type { IAgentNodeSubscriber } from '@zerospin/system-worker/agentNodeRepo/agentNodeRuntimeTypes';
import { RpcTarget } from 'cloudflare:workers';
import { isEqual } from 'es-toolkit';

/** Bind the receive-only RPC to the exact Agent VersionChain. */
export function makeAgentNodeSubscriber<
  KEY extends Readonly<Record<string, string | number>>,
>(
  sourceKey: KEY,
  expectedKey: NoInfer<KEY>,
  receive: IAgentNodeSubscriber['receive'],
): IAgentNodeSubscriber {
  if (!isEqual(sourceKey, expectedKey)) {
    throw makeZerospinError('fanout-source-key-mismatch');
  }
  class AgentNodeSubscriber extends RpcTarget {
    receive(delivery: Parameters<IAgentNodeSubscriber['receive']>[0]) {
      return receive(delivery);
    }
  }
  return new AgentNodeSubscriber();
}
