import type { IEvaluatedServiceCommand } from '@zerospin/core/contracts/evaluatedServiceCommand';
import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { and, asc, gt, lte } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { decodeServiceEvaluatedCommandRow } from '../ServiceVersionChain/evaluatedServiceCommand.js';

import { serviceVersionArchiveDbConfig } from './serviceVersionArchiveDbConfig.js';

export const decodeServiceHistoryCommand = (
  row: typeof serviceVersionArchiveDbConfig.schema.commands.$inferSelect,
) =>
  Effect.runSync(
    serviceVersionArchiveDbConfig.tables.commands
      .decodeRow(row)
      .pipe(Effect.flatMap(decodeServiceEvaluatedCommandRow)),
  );

/** Bound encoded pages before loading the next row, allowing one larger valid command. */
export function readServiceCommandPage(props: {
  db: IDb<typeof serviceVersionArchiveDbConfig>;
  afterIndex: number;
  maxIndex: number;
}) {
  const { db, maxIndex } = props;
  const { commands } = serviceVersionArchiveDbConfig.schema;
  const rows: IEvaluatedServiceCommand[] = [];
  let afterIndex = props.afterIndex;
  let bytes = 0;
  while (rows.length < 64 && afterIndex < maxIndex) {
    const stored = db
      .select()
      .from(commands)
      .where(
        and(
          gt(commands.serviceIndex, afterIndex),
          lte(commands.serviceIndex, maxIndex),
        ),
      )
      .orderBy(asc(commands.serviceIndex))
      .limit(1)
      .get();
    if (stored === undefined || stored.serviceIndex !== afterIndex + 1) {
      throw makeZerospinError('service-version-archive-history-missing');
    }
    const row = decodeServiceHistoryCommand(stored);
    const rowBytes = new TextEncoder().encode(JSON.stringify(row)).byteLength;
    if (rows.length > 0 && bytes + rowBytes > 1_048_576) break;
    rows.push(row);
    afterIndex = row.serviceIndex;
    bytes += rowBytes;
  }
  return rows;
}
