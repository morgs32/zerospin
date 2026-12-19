import type { IDb } from '@zerospin/core/drizzle/types';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { aggregateChainDbConfig } from '../aggregateChainDbConfig.js';
import { applySessionAccessTx } from '../applySessionAccessTx.js';

export interface IOriginalSessionAccess {
  actorName: string;
  userId: string;
  nodeId: string;
  accessSince: Date | null;
}

/** The producer is immutable. A later grant for this user cannot authorize its pending commands. */
export const applyOriginalSessionAccess = Effect.fn(
  'AggregateChain.applyOriginalSessionAccess',
)(function* (props: { db: IDb; request: IOriginalSessionAccess }) {
  const { db, request } = props;
  const { nodeId, actorName, userId, accessSince } = request;
  const producer = db
    .select({ grantId: aggregateChainDbConfig.schema.nodeProducers.grantId })
    .from(aggregateChainDbConfig.schema.nodeProducers)
    .where(eq(aggregateChainDbConfig.schema.nodeProducers.nodeId, nodeId))
    .get();
  if (!producer?.grantId) return false;
  const grant = yield* applySessionAccessTx(db, {
    actorName,
    userId,
    accessSince,
    expectedGrantId: producer.grantId,
    freshOpen: false,
  });
  return grant !== null;
});
