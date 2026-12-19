import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { eq } from 'drizzle-orm';
import { isEqual } from 'es-toolkit';

import { aggregateChainDbConfig } from './aggregateChainDbConfig.js';
import { hasCurrentSessionGrant } from './applySessionAccessTx.js';

export interface IAggregateNodeRegistration {
  grantId?: string;
  aggregateIndex?: number;
  nodeId: string;
  aggregateVersion: number;
  sessionName: string;
  actorName: string;
  actorVersion: number;
  claims: Readonly<Record<string, unknown>>;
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
    grantId,
  } = props;
  if (
    grantId !== undefined &&
    !hasCurrentSessionGrant(tx, { actorName, claims }, grantId)
  ) {
    return yield* makeZerospinError('session-access-revoked');
  }
  const row = tx
    .select()
    .from(aggregateChainDbConfig.schema.nodeProducers)
    .where(eq(aggregateChainDbConfig.schema.nodeProducers.nodeId, nodeId))
    .get();
  if (row !== undefined) {
    const saved =
      yield* aggregateChainDbConfig.tables.nodeProducers.decodeRow(row);
    if (
      saved.grantId !== (grantId ?? null) ||
      saved.aggregateVersion !== aggregateVersion ||
      saved.sessionName !== sessionName ||
      saved.actorName !== actorName ||
      saved.actorVersion !== actorVersion ||
      !isEqual(saved.claims, claims)
    ) {
      return yield* makeZerospinError('node-admission-identity-mismatch');
    }
    return true;
  }
  if (!create) return false;
  const producer = yield* aggregateChainDbConfig.tables.nodeProducers.encodeRow(
    {
      nodeId,
      grantId: grantId ?? null,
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
