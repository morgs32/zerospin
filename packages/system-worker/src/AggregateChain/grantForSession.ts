import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { and, desc, eq, isNull } from 'drizzle-orm';

import { aggregateChainDbConfig } from './aggregateChainDbConfig.js';

type IGrantDb = Pick<IDb, 'select' | 'insert' | 'update'>;
interface ISubject {
  actorName: string;
  userId: string;
}
const grants = aggregateChainDbConfig.schema.sessionGrants;

function latest(db: IGrantDb, subject: ISubject) {
  return db
    .select()
    .from(grants)
    .where(
      and(
        eq(grants.actorName, subject.actorName),
        eq(grants.userId, subject.userId),
      ),
    )
    .orderBy(desc(grants.startedAt))
    .limit(1)
    .get();
}

/** Only an authorized open can establish the initial grant. A missing historical grant never means seed. */
export function grantForSession(
  db: IGrantDb,
  subject: ISubject & { grantId?: string | undefined },
) {
  if (subject.grantId !== undefined) {
    const prior = db
      .select()
      .from(grants)
      .where(eq(grants.grantId, subject.grantId))
      .get();
    if (
      !prior ||
      prior.actorName !== subject.actorName ||
      prior.userId !== subject.userId
    ) {
      throw makeZerospinError('session-access-revoked');
    }
    return prior;
  }
  const prior = latest(db, subject);
  if (prior) return prior;
  return db
    .insert(grants)
    .values({
      actorName: subject.actorName,
      userId: subject.userId,
      grantId: crypto.randomUUID(),
      startedAt: 0,
      endedAt: null,
    })
    .returning()
    .get()!;
}

/** Apply only original, ordered, successful transitions with the command receipt. */
export function recordAccessChanges(
  db: IGrantDb,
  index: number,
  changes: readonly (ISubject & { allowed: boolean })[],
) {
  for (const { actorName, userId, allowed } of changes) {
    const prior = latest(db, { actorName, userId });
    if (allowed) {
      if (prior?.endedAt === null) continue;
      db.insert(grants)
        .values({
          actorName,
          userId,
          grantId: crypto.randomUUID(),
          startedAt: index,
          endedAt: null,
        })
        .run();
    } else if (!prior) {
      // A release still at seed must not admit this user even if nobody opened the original grant.
      db.insert(grants)
        .values({
          actorName,
          userId,
          grantId: crypto.randomUUID(),
          startedAt: 0,
          endedAt: index,
        })
        .run();
    } else if (prior.endedAt === null) {
      db.update(grants)
        .set({ endedAt: index })
        .where(and(eq(grants.grantId, prior.grantId), isNull(grants.endedAt)))
        .run();
    }
  }
}

/** Resolve after the preceding original finalized. Never reinterpret a Node under a later grant. */
export function sessionRevokedBeforeExecution(
  db: Pick<IDb, 'select'>,
  nodeId: string,
) {
  const { nodeProducers } = aggregateChainDbConfig.schema;
  const binding = db
    .select({
      grantId: nodeProducers.grantId,
      endedAt: grants.endedAt,
      id: grants.grantId,
    })
    .from(nodeProducers)
    .leftJoin(grants, eq(grants.grantId, nodeProducers.grantId))
    .where(eq(nodeProducers.nodeId, nodeId))
    .get();
  return (
    binding != null &&
    binding.grantId !== null &&
    (binding.id === null || binding.endedAt !== null)
  );
}
