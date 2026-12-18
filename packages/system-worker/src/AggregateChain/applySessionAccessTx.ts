import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import { and, eq } from 'drizzle-orm';

import { aggregateChainDbConfig } from './aggregateChainDbConfig.js';

interface ISubject {
  actorName: string;
  userId: string;
}

const { sessionGrants, commandProgress } = aggregateChainDbConfig.schema;

export function readCurrentSessionGrant(
  db: Pick<IDb, 'select'>,
  { actorName, userId }: ISubject,
) {
  return db
    .select()
    .from(sessionGrants)
    .where(
      and(
        eq(sessionGrants.actorName, actorName),
        eq(sessionGrants.userId, userId),
      ),
    )
    .get();
}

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
    readCurrentSessionGrant(db, { actorName, userId })?.grantId === grantId
  );
}

/** Compare the identity observed before the check, including absence. A denial
 * returns null so that removing the old grant commits before the caller refuses access. */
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
  const current = readCurrentSessionGrant(tx, props);
  // Concurrent fresh opens may reuse the same uninterrupted period without
  // changing it. A capability or producer must also own this exact grant.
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
  if (current) {
    tx.delete(sessionGrants)
      .where(eq(sessionGrants.grantId, current.grantId))
      .run();
  }
  if (!freshOpen || accessSince === null) return null;

  const progress = tx
    .select()
    .from(commandProgress)
    .where(eq(commandProgress.singleton, 1))
    .get();
  if (!progress) {
    return yield* makeZerospinError('aggregate-command-progress-missing');
  }
  return tx
    .insert(sessionGrants)
    .values({
      actorName,
      userId,
      grantId: crypto.randomUUID(),
      accessSince,
      startedAt: progress.finalizedThroughIndex,
    })
    .returning()
    .get()!;
});
