import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import { and, eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { aggregateChainDbConfig } from './aggregateChainDbConfig.js';

interface ISubject {
  actorName: string;
  userId: string;
}

function grantSubject({ actorName, userId }: ISubject) {
  return and(
    eq(aggregateChainDbConfig.schema.sessionGrants.actorName, actorName),
    eq(aggregateChainDbConfig.schema.sessionGrants.userId, userId),
  );
}

export function readCurrentSessionGrantId(
  db: Pick<IDb, 'select'>,
  subject: ISubject,
) {
  return db
    .select({ grantId: aggregateChainDbConfig.schema.sessionGrants.grantId })
    .from(aggregateChainDbConfig.schema.sessionGrants)
    .where(grantSubject(subject))
    .get()?.grantId;
}

export const readCurrentSessionGrant = Effect.fn(
  'AggregateChain.readCurrentSessionGrant',
)(function* (props: ISubject & { db: Pick<IDb, 'select'> }) {
  const { db, actorName, userId } = props;
  const row = db
    .select()
    .from(aggregateChainDbConfig.schema.sessionGrants)
    .where(grantSubject({ actorName, userId }))
    .get();
  return row === undefined
    ? undefined
    : yield* aggregateChainDbConfig.tables.sessionGrants.decodeRow(row);
});

/** Check the registered Actor declaration even when a Node omits its grant. */
export function matchesActorSessionAccess(
  spec: ISystemSpec,
  aggregateName: string,
  { actorName, actorVersion }: { actorName: string; actorVersion: number },
  grantId: string | undefined,
) {
  const actor =
    spec.aggregates[aggregateName]?.actorVersions[actorName]?.[actorVersion];
  return (actor?.sessionAccess !== undefined) === (grantId !== undefined);
}

export function hasCurrentSessionGrant(
  db: Pick<IDb, 'select'>,
  {
    actorName,
    claims,
  }: { actorName: string; claims: Readonly<Record<string, unknown>> },
  grantId: string,
) {
  const userId = claims.userId;
  return (
    typeof userId === 'string' &&
    readCurrentSessionGrantId(db, { actorName, userId }) === grantId
  );
}

/*
 * Reconcile an asynchronous access check with the grant now in storage.
 * A late answer must never revoke a newer uninterrupted period.
 *
 * 1. Reuse continuous access or reject a stale decision.
 * 2. Invalidate a grant that ended.
 * 3. Issue a new grant only for an authorized open.
 */
export const applySessionAccessTx = makeTx(
  'AggregateChain.applySessionAccessTx',
)(function* (
  tx: ITx<typeof aggregateChainDbConfig>,
  props: ISubject & {
    expectedGrantId: string | null;
    freshOpen: boolean;
    accessSince: Date | null | undefined;
  },
) {
  const { actorName, userId, expectedGrantId, freshOpen, accessSince } = props;

  // 1 — Two concurrent fresh opens may share a grant for the same access period.
  const current = yield* readCurrentSessionGrant({ db: tx, actorName, userId });
  const expected = (current?.grantId ?? null) === expectedGrantId;
  if (
    current &&
    (expected || freshOpen) &&
    current.accessSince.getTime() === accessSince?.getTime()
  ) {
    return current;
  }
  if (!expected) return null;
  if (
    accessSince === undefined ||
    (accessSince !== null && !Number.isFinite(accessSince.getTime()))
  ) {
    return yield* makeZerospinError('session-grant-unavailable');
  }

  // 2 — Returning null commits the deletion. Failing this transaction would restore it.
  if (current) {
    tx.delete(aggregateChainDbConfig.schema.sessionGrants)
      .where(
        eq(
          aggregateChainDbConfig.schema.sessionGrants.grantId,
          current.grantId,
        ),
      )
      .run();
  }
  if (!freshOpen || accessSince === null) return null;

  // 3 — The finalized index sets a snapshot floor. A remote membership change
  // can leave this index unchanged, so every new grant still needs a fresh ID.
  const progress = tx
    .select({
      finalizedThroughIndex:
        aggregateChainDbConfig.schema.commandProgress.finalizedThroughIndex,
    })
    .from(aggregateChainDbConfig.schema.commandProgress)
    .where(eq(aggregateChainDbConfig.schema.commandProgress.singleton, 1))
    .get();
  if (!progress) {
    return yield* makeZerospinError('aggregate-command-progress-missing');
  }
  const grant = {
    actorName,
    userId,
    grantId: crypto.randomUUID(),
    accessSince,
    startedAt: progress.finalizedThroughIndex,
  };
  const encoded =
    yield* aggregateChainDbConfig.tables.sessionGrants.encodeRow(grant);
  tx.insert(aggregateChainDbConfig.schema.sessionGrants).values(encoded).run();
  return grant;
});
