import type { ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { agentNodeProducerDbConfig } from './agentNodeProducerDbConfig.js';

const table = agentNodeProducerDbConfig.schema.agentNodeProducers;

/** Admission and acknowledgement use the installed version even for repeated positions. */
export const readActiveAgentProducer = Effect.fn(
  'AgentNodeProducer.readActive',
)(function* (tx: Pick<ITx, 'select'>, agentName: string, agentVersion: number) {
  const producer = tx
    .select()
    .from(table)
    .where(eq(table.agentName, agentName))
    .get();
  if (
    producer?.agentVersion !== agentVersion ||
    producer?.lastPushIndex == null
  ) {
    return yield* makeZerospinError('agent-node-producer-version-conflict');
  }
  return {
    agentName: producer.agentName,
    agentVersion: producer.agentVersion,
    lastPushIndex: producer.lastPushIndex,
  };
});

/** The Chain appends the admitted command and advances this position in one transaction. */
export function acknowledgeAgentNodeCommand(
  tx: ITx,
  agentName: string,
  pushIndex: number,
) {
  tx.update(table)
    .set({ lastPushIndex: pushIndex })
    .where(eq(table.agentName, agentName))
    .run();
}
