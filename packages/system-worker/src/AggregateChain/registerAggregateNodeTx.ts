import type { SessionIdentityClaimsSchema } from '@zerospin/core/aggregateSession/sessionIdentityBindings';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import { sameSessionIdentity } from '@zerospin/core/identity/sameSessionIdentity';
import { makeZerospinError } from '@zerospin/error';
import { eq } from 'drizzle-orm';

import { aggregateChainDbConfig } from './aggregateChainDbConfig.js';

export interface IAggregateNodeRegistration {
  nodeId: string;
  aggregateVersion: number;
  sessionName: string;
  actorName: string;
  actorVersion: number;
  claims: typeof SessionIdentityClaimsSchema.Type;
  create: boolean;
}

/** Register a fresh producer or verify an existing producer without advancing it. */
export const registerAggregateNodeTx = makeTx(
  'AggregateChain.registerAggregateNodeTx',
)(function* (
  tx: ITx<typeof aggregateChainDbConfig>,
  props: IAggregateNodeRegistration,
) {
  const {
    nodeId,
    aggregateVersion,
    sessionName,
    actorName,
    actorVersion,
    claims,
    create,
  } = props;
  const row = tx
    .select()
    .from(aggregateChainDbConfig.schema.nodeProducers)
    .where(eq(aggregateChainDbConfig.schema.nodeProducers.nodeId, nodeId))
    .get();
  if (row !== undefined) {
    const saved =
      yield* aggregateChainDbConfig.tables.nodeProducers.decodeRow(row);
    if (
      saved.aggregateVersion !== aggregateVersion ||
      saved.sessionName !== sessionName ||
      saved.actorName !== actorName ||
      saved.actorVersion !== actorVersion ||
      !sameSessionIdentity(saved.claims, claims)
    ) {
      return yield* makeZerospinError('node-admission-identity-mismatch');
    }
    return true;
  }
  if (!create) return false;
  const producer = yield* aggregateChainDbConfig.tables.nodeProducers.encodeRow(
    {
      nodeId,
      lastPushIndex: 0,
      lastCommandId: null,
      aggregateVersion,
      sessionName,
      actorName,
      actorVersion,
      claims,
    },
  );
  tx.insert(aggregateChainDbConfig.schema.nodeProducers).values(producer).run();
  return true;
});
