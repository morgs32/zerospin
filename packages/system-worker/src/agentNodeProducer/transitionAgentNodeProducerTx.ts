import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { eq } from 'drizzle-orm';
import * as Schema from 'effect/Schema';

import { agentNodeProducerDbConfig } from './agentNodeProducerDbConfig.js';

const AgentNodeVersionSchema = Schema.Struct({
  agentName: Schema.NonEmptyString,
  agentVersion: VersionSchema,
});

export type IAgentNodeVersion = typeof AgentNodeVersionSchema.Type;

/** Repeating the same transition preserves every command admitted since it committed. */
export const transitionAgentNodeProducerTx = makeTx(
  'AgentNodeProducer.transition',
)(function* (tx: ITx, input: IAgentNodeVersion, active: boolean) {
  const { agentName, agentVersion } = yield* Schema.decodeUnknownEffect(
    AgentNodeVersionSchema,
  )(input, { onExcessProperty: 'error' });
  const table = agentNodeProducerDbConfig.schema.agentNodeProducers;
  const previous = tx
    .select()
    .from(table)
    .where(eq(table.agentName, agentName))
    .get();
  if (previous !== undefined) {
    // A later version already fences this retired producer, including after a lost reply.
    if (!active && previous.agentVersion > agentVersion) return;
    if (
      previous.agentVersion > agentVersion ||
      (previous.agentVersion === agentVersion &&
        active &&
        previous.lastPushIndex === null)
    ) {
      return yield* makeZerospinError('agent-node-producer-version-conflict');
    }
    if (
      previous.agentVersion === agentVersion &&
      (previous.lastPushIndex !== null) === active
    ) {
      return;
    }
  }
  const state = { agentVersion, lastPushIndex: active ? 0 : null };
  tx.insert(table)
    .values({ agentName, ...state })
    .onConflictDoUpdate({
      target: table.agentName,
      set: state,
    })
    .run();
});
