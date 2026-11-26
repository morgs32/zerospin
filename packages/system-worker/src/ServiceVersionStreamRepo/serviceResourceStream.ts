import type { IDb } from '@zerospin/core/drizzle/types';
import { asc, sql } from 'drizzle-orm';
import type * as Schema from 'effect/Schema';

import { genesisDispositionChainHash } from '../serviceDispositionChainHash/serviceDispositionChainHash.js';

import { serviceVersionStreamDbConfig } from './serviceVersionStreamDbConfig.js';

const { resources, streamHead } = serviceVersionStreamDbConfig.schema;

type IServiceResourceChange = {
  modelName: string;
  resourceId: string;
} & (
  | { deleted: true; resource: null }
  | { deleted: false; resource: Readonly<Record<string, Schema.Json>> }
);

type IServiceResourceCursor = {
  lastIndex: number;
  modelName: string;
  resourceId: string;
};

export function applyChanges(
  db: IDb,
  props: {
    serviceIndex: number;
    dispositionChainHash: string;
    changes: readonly IServiceResourceChange[];
  },
) {
  db.transaction(tx => {
    const head = tx.select().from(streamHead).get();
    const appliedThrough = head?.appliedThrough ?? 0;
    if (
      props.serviceIndex === appliedThrough &&
      head?.dispositionChainHash !== props.dispositionChainHash
    ) {
      throw new Error('Service stream dispositionChainHash mismatch');
    }
    if (props.serviceIndex <= appliedThrough) return;
    if (props.serviceIndex !== appliedThrough + 1)
      throw new Error('Service stream serviceIndex gap');
    for (const change of props.changes) {
      const resource = change.deleted ? null : JSON.stringify(change.resource);
      const values = { ...change, resource, lastIndex: props.serviceIndex };
      tx.insert(resources)
        .values(values)
        .onConflictDoUpdate({
          target: [resources.modelName, resources.resourceId],
          set: {
            resource,
            deleted: change.deleted,
            lastIndex: props.serviceIndex,
          },
        })
        .run();
    }
    const progress = {
      appliedThrough: props.serviceIndex,
      dispositionChainHash: props.dispositionChainHash,
    };
    tx.insert(streamHead)
      .values({ singletonId: 1, ...progress })
      .onConflictDoUpdate({
        target: streamHead.singletonId,
        set: progress,
      })
      .run();
  });
}

export function readPage(db: IDb, cursor: IServiceResourceCursor | null) {
  return db.transaction(tx => {
    const rows = tx
      .select()
      .from(resources)
      .where(
        cursor === null
          ? undefined
          : sql`(${resources.lastIndex}, ${resources.modelName}, ${resources.resourceId}) > (${cursor.lastIndex}, ${cursor.modelName}, ${cursor.resourceId})`,
      )
      .orderBy(
        asc(resources.lastIndex),
        asc(resources.modelName),
        asc(resources.resourceId),
      )
      .limit(65)
      .all();
    if (rows.length > 64) return { rows: rows.slice(0, 64), checkpoint: null };
    const head = tx.select().from(streamHead).get();
    return {
      rows,
      checkpoint: {
        caughtUpThrough: head?.appliedThrough ?? 0,
        dispositionChainHash:
          head?.dispositionChainHash ?? genesisDispositionChainHash(),
      },
    };
  });
}
