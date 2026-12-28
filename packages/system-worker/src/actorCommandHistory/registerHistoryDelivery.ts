import type { IDb } from '@zerospin/core/drizzle/types';
import { canonicalSessionIdentity } from '@zerospin/core/identity/sameSessionIdentity';
import { asc, eq, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { aggregateChainDbConfig } from '../AggregateChain/aggregateChainDbConfig.js';
import { makeDeliveryAttempts } from '../makeRecoveryRegistry/makeDeliveryAttempts.js';
import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import type { serviceChainDbConfig } from '../ServiceChain/serviceChainDbConfig.js';

import { actorCommandIdentity } from './actorCommandIdentity.js';

const decodeIdentity = Schema.decodeUnknownSync(actorCommandIdentity);

type IHistoryOutbox =
  | typeof aggregateChainDbConfig.schema.actorCommandOutbox
  | typeof serviceChainDbConfig.schema.actorCommandOutbox;

/*
 * A live attempt owns one destination until its ordered batch is acknowledged
 * or a send fails. After eviction, only unacknowledged SQL rows need a retry.
 */
export function registerHistoryDelivery<ROW, SERVICES>(props: {
  db: IDb;
  table: IHistoryOutbox;
  recoveryRegistry: IRecoveryRegistry<SERVICES>;
  decodeRow(input: unknown): ROW;
  append(row: ROW): Effect.Effect<void, unknown>;
}) {
  const { db, table, recoveryRegistry, decodeRow, append } = props;
  const claim = makeDeliveryAttempts<string>();
  const deliver = Effect.fn('actorCommandOutbox.deliver')(function* (
    indices: readonly number[],
  ) {
    for (const index of indices) {
      const position = eq(table.sourceIndex, index);
      const row = db.select().from(table).where(position).get();
      // A missing reply must release this destination's claim. The Chain
      // acknowledges an exact retry even if the first append committed.
      yield* append(decodeRow(row)).pipe(Effect.timeout('30 seconds'));
      db.delete(table).where(position).run();
    }
  });

  recoveryRegistry.register(
    'actorCommandOutbox',
    Effect.sync(() => {
      // A stalled identity can accumulate many large payloads. Read only
      // routing fields until a destination has a live delivery attempt.
      const pending = db
        .select({
          sourceIndex: table.sourceIndex,
          identity: table.identity,
          actorName: sql<string>`json_extract(${table.command}, '$.actorName')`,
        })
        .from(table)
        .orderBy(asc(table.sourceIndex))
        .all();
      const groups = new Map<string, number[]>();
      for (const { sourceIndex, identity, actorName } of pending) {
        const destination = canonicalSessionIdentity([
          actorName,
          decodeIdentity(identity),
        ]);
        const group = groups.get(destination);
        if (group) group.push(sourceIndex);
        else groups.set(destination, [sourceIndex]);
      }
      for (const [destination, indices] of groups) {
        const attempt = claim(destination, deliver(indices));
        if (attempt) recoveryRegistry.start(attempt);
      }
    }),
    () =>
      db.select({ index: table.sourceIndex }).from(table).limit(1).get() !==
      undefined,
  );
}
