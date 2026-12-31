import type { IDb } from '@zerospin/core/drizzle/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { and, asc, eq, gt, lte } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { getPublishedServiceHistory } from './getPublishedServiceHistory.js';
import {
  decodePublishedInput,
  readOriginalInput,
} from './readOriginalEvaluation.js';
import { readServiceCommandOccurrence } from './readServiceCommandOccurrence.js';
import { serviceChainDbConfig } from './serviceChainDbConfig.js';
import type { IServiceCommandOccurrence } from './types.js';

/** Read a finalized replay page from published history or the local suffix. */
export const readReplayCommandsPage = Effect.fn(
  'ServiceChain.readReplayCommandsPage',
)(function* (
  db: IDb<typeof serviceChainDbConfig>,
  key: { systemId: string; serviceName: string },
  page: { afterIndex: number; maxIndex?: number },
) {
  const { commands, finalizedPosition } = serviceChainDbConfig.schema;
  const progress = db
    .select()
    .from(finalizedPosition)
    .where(eq(finalizedPosition.singleton, 1))
    .get();
  const lastIndex = progress?.lastIndex ?? 0;
  const compactedThroughIndex = progress?.compactedThroughIndex ?? 0;
  const maxIndex = Math.min(lastIndex, page.maxIndex ?? lastIndex);
  if (page.afterIndex >= maxIndex) return { lastIndex, rows: [] };
  if (page.afterIndex < compactedThroughIndex) {
    const throughIndex = Math.min(maxIndex, compactedThroughIndex);
    const { history, publisherVersion } = yield* getPublishedServiceHistory({
      db,
      key,
      throughIndex,
    });
    const reply = yield* Effect.promise(() =>
      history.getEvaluatedCommandPage({
        afterIndex: page.afterIndex,
        maxIndex: throughIndex,
      }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    const retained = yield* Schema.decodeUnknownEffect(
      Schema.Struct({
        rows: Schema.Array(Schema.Unknown),
        lastIndex: Schema.Int.check(
          Schema.isGreaterThanOrEqualTo(throughIndex),
        ),
      }),
    )(reply, { onExcessProperty: 'error' }).pipe(
      mapParseError({
        code: 'service-history-page-invalid',
        prefix: 'Invalid Service history page',
      }),
    );
    if (retained.rows.length === 0) {
      return yield* makeZerospinError('service-finalized-history-missing');
    }
    const rows: { row: IServiceCommandOccurrence; index: number }[] = [];
    let bytes = 0;
    for (const evaluated of retained.rows) {
      const index = page.afterIndex + rows.length + 1;
      if (index > throughIndex || rows.length >= 64) {
        return yield* makeZerospinError('service-finalized-history-missing');
      }
      const evidence = yield* decodePublishedInput({
        key,
        serviceIndex: index,
        publisherVersion,
        reply: evaluated,
      });
      const row = yield* readOriginalInput({ key, evidence });
      const rowBytes = new TextEncoder().encode(JSON.stringify(row)).byteLength;
      if (rows.length > 0 && bytes + rowBytes > 1_048_576) break;
      rows.push({ row, index });
      bytes += rowBytes;
    }
    return { rows, lastIndex };
  }

  const rows: { row: IServiceCommandOccurrence; index: number }[] = [];
  let afterIndex = page.afterIndex;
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
      return yield* makeZerospinError('service-finalized-history-missing');
    }
    const row = readServiceCommandOccurrence(stored, key);
    if (row.origin !== 'subscription' && row.outcome === null) {
      return yield* makeZerospinError('service-finalized-history-missing');
    }
    const rowBytes = new TextEncoder().encode(JSON.stringify(row)).byteLength;
    if (rows.length > 0 && bytes + rowBytes > 1_048_576) break;
    rows.push({ row, index: row.serviceIndex });
    bytes += rowBytes;
    afterIndex = row.serviceIndex;
  }
  return { lastIndex, rows };
});
