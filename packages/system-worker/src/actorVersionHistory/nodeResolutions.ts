import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { and, desc, eq, gt, lte } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { actorChainDbConfig } from './actorChainDbConfig.js';
import {
  versionFilter,
  type IActorRow,
  type IActorVersion,
} from './actorRows.js';

const { resolutionPositions: positions } = actorChainDbConfig.schema;
export type IResolutionOwner = { nodeId: string; sessionName: string };
function nodeFilter(version: IActorVersion, nodeId: string) {
  return and(versionFilter(positions, version), eq(positions.nodeId, nodeId));
}

export function resolvedThrough(
  db: Pick<IDb, 'select'>,
  version: IActorVersion,
  owner: IResolutionOwner,
  throughIndex: number,
) {
  const row = db
    .select()
    .from(positions)
    .where(
      and(
        nodeFilter(version, owner.nodeId),
        lte(positions.ownerIndex, throughIndex),
      ),
    )
    .orderBy(desc(positions.ownerIndex))
    .limit(1)
    .get();
  if (row && row.sessionName !== owner.sessionName) {
    return Effect.fail(makeZerospinError('node-recovery-caller-mismatch'));
  }
  return Effect.succeed(row?.pushIndex ?? 0);
}

export function missingPositions(
  db: IDb,
  version: IActorVersion,
  owner: IResolutionOwner,
  afterPushIndex: number,
  throughIndex: number,
  limit: number,
) {
  return db
    .select({ ownerIndex: positions.ownerIndex })
    .from(positions)
    .where(
      and(
        nodeFilter(version, owner.nodeId),
        gt(positions.pushIndex, afterPushIndex),
        lte(positions.ownerIndex, throughIndex),
      ),
    )
    .orderBy(positions.pushIndex)
    .limit(limit)
    .all();
}

// The local SQL uniqueness constraint alone no longer covers a relocated push.
export function recordResolutionPosition(
  tx: ITx,
  version: IActorVersion,
  row: IActorRow,
) {
  return Effect.gen(function* () {
    const resolution = row.commandResolution;
    if (!resolution) return;
    const previous = yield* resolvedThrough(
      tx,
      version,
      resolution,
      row.ownerIndex - 1,
    );
    if (resolution.pushIndex !== previous + 1) {
      return yield* makeZerospinError('node-outcome-gap');
    }
    const { nodeId, sessionName, pushIndex } = resolution;
    tx.insert(positions)
      .values({
        ...version,
        nodeId,
        sessionName,
        pushIndex,
        ownerIndex: row.ownerIndex,
      })
      .run();
  });
}
