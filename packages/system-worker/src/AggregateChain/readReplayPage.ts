import type { IDb } from '@zerospin/core/drizzle/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { and, asc, eq, gt, lte } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { aggregateChainDbConfig } from './aggregateChainDbConfig.js';
import { getPublishedAggregateHistory } from './getPublishedAggregateHistory.js';
import { readAdmittedAggregateCommand } from './readAdmittedAggregateCommand.js';
import {
  decodePublishedInput,
  readOriginalInput,
} from './readOriginalEvaluation.js';
import type { IAdmittedAggregateCommand } from './types.js';

/** Read one bounded portion of the finalized logical history without progressing original execution. */
export const readReplayPage = Effect.fn('AggregateChain.readReplayPage')(
  function* (
    db: IDb,
    page: { afterIndex: number; maxIndex?: number },
    key: { systemId: string; aggregateId: string; aggregateName: string },
  ) {
    const { commandProgress, commands } = aggregateChainDbConfig.schema;
    const progress = db
      .select()
      .from(commandProgress)
      .where(eq(commandProgress.singleton, 1))
      .get();
    if (progress === undefined) {
      return yield* makeZerospinError('aggregate-command-progress-missing');
    }
    const lastIndex = progress.finalizedThroughIndex;
    const maximum = Math.min(lastIndex, page.maxIndex ?? lastIndex);
    if (page.afterIndex >= maximum) return { rows: [], lastIndex };
    if (page.afterIndex < progress.compactedThroughIndex) {
      const throughIndex = Math.min(maximum, progress.compactedThroughIndex);
      const { history, publisherVersion } = yield* getPublishedAggregateHistory(
        {
          db,
          key,
          throughIndex,
        },
      );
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
          code: 'aggregate-history-page-invalid',
          prefix: 'Invalid Aggregate history page',
        }),
      );
      if (retained.rows.length === 0) {
        return yield* makeZerospinError('aggregate-history-missing');
      }
      const rows: { row: IAdmittedAggregateCommand; index: number }[] = [];
      let bytes = 0;
      for (const evaluated of retained.rows) {
        const index = page.afterIndex + rows.length + 1;
        if (index > throughIndex || rows.length >= 64) {
          return yield* makeZerospinError('aggregate-history-missing');
        }
        const evidence = yield* decodePublishedInput({
          key,
          aggregateIndex: index,
          publisherVersion,
          reply: evaluated,
        });
        const row = yield* readOriginalInput({ key, evidence });
        const rowBytes = new TextEncoder().encode(
          JSON.stringify(row),
        ).byteLength;
        if (rows.length > 0 && bytes + rowBytes > 1_048_576) break;
        rows.push({ row, index });
        bytes += rowBytes;
      }
      return { rows, lastIndex };
    }
    const rows: { row: IAdmittedAggregateCommand; index: number }[] = [];
    let afterIndex = page.afterIndex;
    let bytes = 0;
    while (rows.length < 64 && afterIndex < maximum) {
      const row = db
        .select()
        .from(commands)
        .where(
          and(
            gt(commands.aggregateIndex, afterIndex),
            lte(commands.aggregateIndex, maximum),
          ),
        )
        .orderBy(asc(commands.aggregateIndex))
        .limit(1)
        .get();
      if (row === undefined || row.aggregateIndex !== afterIndex + 1) {
        return yield* makeZerospinError('aggregate-history-missing');
      }
      const admitted = readAdmittedAggregateCommand(row, key);
      if (admitted.origin !== 'subscription' && admitted.outcome === null) {
        return yield* makeZerospinError('aggregate-history-missing');
      }
      const commandBytes = new TextEncoder().encode(
        JSON.stringify(admitted),
      ).byteLength;
      if (rows.length > 0 && bytes + commandBytes > 1024 * 1024) break;
      rows.push({ row: admitted, index: admitted.aggregateIndex });
      bytes += commandBytes;
      afterIndex = admitted.aggregateIndex;
    }
    return { rows, lastIndex };
  },
);
