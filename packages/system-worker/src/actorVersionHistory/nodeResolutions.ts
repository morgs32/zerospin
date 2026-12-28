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

export function resolvedThrough(props: {
  db: Pick<IDb, 'select'>;
  version: IActorVersion;
  owner: IResolutionOwner;
  throughIndex: number;
}) {
  const { db, version, owner, throughIndex } = props;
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

export function missingPositions(props: {
  db: IDb;
  version: IActorVersion;
  owner: IResolutionOwner;
  afterPushIndex: number;
  throughIndex: number;
  limit: number;
}) {
  const { db, version, owner, afterPushIndex, throughIndex, limit } = props;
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

// Hold the version's append permit through validation, Archive relocation and
// commit. Consecutive pushes in this batch share the first durable lookup.
export const validateResolutions = Effect.fn('ActorChain.validateResolutions')(
  function* (props: {
    db: IDb;
    version: IActorVersion;
    rows: readonly IActorRow[];
  }) {
    const { db, version, rows } = props;
    const progress = new Map<
      string,
      { sessionName: string; pushIndex: number }
    >();
    for (const { commandResolution, ownerIndex } of rows) {
      if (!commandResolution) continue;
      const { nodeId, sessionName, pushIndex } = commandResolution;
      const prior = progress.get(nodeId);
      if (prior && prior.sessionName !== sessionName) {
        return yield* makeZerospinError('node-recovery-caller-mismatch');
      }
      const previous =
        prior?.pushIndex ??
        (yield* resolvedThrough({
          db,
          version,
          owner: commandResolution,
          throughIndex: ownerIndex - 1,
        }));
      if (pushIndex !== previous + 1) {
        return yield* makeZerospinError('node-outcome-gap');
      }
      progress.set(nodeId, { sessionName, pushIndex });
    }
  },
);

export function recordResolutionPosition(props: {
  tx: ITx;
  version: IActorVersion;
  row: IActorRow;
}) {
  const { tx, version, row } = props;
  const { commandResolution, ownerIndex } = row;
  if (!commandResolution) return;
  const { nodeId, sessionName, pushIndex } = commandResolution;
  tx.insert(positions)
    .values({ ...version, nodeId, sessionName, pushIndex, ownerIndex })
    .run();
}
