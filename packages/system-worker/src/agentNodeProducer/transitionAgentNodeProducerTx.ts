import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { eq } from 'drizzle-orm';

import { agentNodeProducerDbConfig } from './agentNodeProducerDbConfig.js';
import type { IAgentNodeVersion } from './AgentNodeVersionSchema.js';

/** Repeating the same transition preserves every command admitted since it committed. */
export const transitionAgentNodeProducerTx = makeTx(
  'AgentNodeProducer.transition',
)(function* (
  tx: ITx,
  { agentName, agentVersion }: IAgentNodeVersion,
  operation: 'activate' | 'retire',
) {
  const table = agentNodeProducerDbConfig.schema.agentNodeProducers;
  const previous = tx
    .select()
    .from(table)
    .where(eq(table.agentName, agentName))
    .get();
  if (previous && previous.agentVersion >= agentVersion) {
    if (operation === 'activate') {
      // A lost activation reply must never reset a live checkpoint or reopen a retirement.
      if (
        previous.agentVersion === agentVersion &&
        previous.lastPushIndex !== null
      ) {
        return;
      }
      return yield* makeZerospinError('agent-node-producer-version-conflict');
    }
    if (
      previous.agentVersion > agentVersion ||
      previous.lastPushIndex === null
    ) {
      return;
    }
  }
  // Removing an uninstalled successor fences it and every earlier producer.
  const state = {
    agentVersion,
    lastPushIndex: operation === 'activate' ? 0 : null,
  };
  tx.insert(table)
    .values({ agentName, ...state })
    .onConflictDoUpdate({
      target: table.agentName,
      set: state,
    })
    .run();
});
