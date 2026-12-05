import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { and, asc, gt, lte } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { readServiceHistoryCheckpoint } from './readServiceHistoryCheckpoint.js';
import { serviceAgentVersionChainDbConfig } from './serviceAgentVersionChainDbConfig.js';
export { readServiceHistoryCheckpoint };

/** Read a contiguous retained public page, including empty selected transitions. */
export function readServiceAgentCommandPage(props: {
  db: IDb;
  afterServiceIndex: number;
  throughServiceIndex: number;
}) {
  const { afterServiceIndex, throughServiceIndex, db } = props;

  if (
    !Number.isSafeInteger(afterServiceIndex) ||
    afterServiceIndex < 0 ||
    !Number.isSafeInteger(throughServiceIndex) ||
    throughServiceIndex < afterServiceIndex
  ) {
    throw makeZerospinError('session-replay-cursor-invalid');
  }
  const table = serviceAgentVersionChainDbConfig.schema.exposedCommands;
  return db
    .select()
    .from(table)
    .where(
      and(
        gt(table.serviceIndex, afterServiceIndex),
        lte(table.serviceIndex, throughServiceIndex),
      ),
    )
    .orderBy(asc(table.serviceIndex))
    .limit(64)
    .all()
    .map((row, i) => {
      if (row.serviceIndex !== afterServiceIndex + i + 1) {
        throw makeZerospinError('session-replay-gap');
      }
      const { pushIndex, ...publication } = Effect.runSync(
        serviceAgentVersionChainDbConfig.tables.exposedCommands.decodeRow(row),
      );
      return {
        ...publication,
        failure: null,
        ...(pushIndex === null ? {} : { pushIndex }),
      };
    });
}
