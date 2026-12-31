import { expect, it } from '@effect/vitest';
import { encodeCommandOutcomeColumns } from '@zerospin/core/contracts/commandOutcomeColumns';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import { Clock, Deferred, Effect, Schema } from 'effect';
import * as TestClock from 'effect/testing/TestClock';
import { vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Exercise the owner Chain's private delivery queue and storage. */
import { restoreHistoryOutcomeRow } from '../../../packages/system-worker/src/actorCommandHistory/historyOutcomeRow.ts';
import { registerHistoryDelivery } from '../../../packages/system-worker/src/actorCommandHistory/registerHistoryDelivery.ts';
import { aggregateChainDbConfig } from '../../../packages/system-worker/src/AggregateChain/aggregateChainDbConfig.ts';

/* oxlint-enable eslint/no-restricted-imports */
import { openSelectionAlarms } from './selection/openSelectionAlarms.ts';

it.effect(
  'retries a stalled private append before sending the next command without eviction',
  () =>
    Effect.gen(function* () {
      const db = yield* openHarnessDb(aggregateChainDbConfig);
      const { alarms, recoveryRegistry, settled } = yield* openSelectionAlarms;
      const clock = yield* Clock.Clock;
      const now = vi
        .spyOn(Date, 'now')
        .mockImplementation(() => clock.currentTimeMillisUnsafe());
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          now.mockRestore();
        }),
      );
      const table = aggregateChainDbConfig.schema.actorCommandOutbox;
      const codec = aggregateChainDbConfig.tables.actorCommandOutbox.codec;
      const rows = [1, 4].map(sourceIndex =>
        Schema.encodeSync(codec)({
          sourceIndex,
          identity: { userId: 'one' },
          command: {
            id: `cmd_team_${sourceIndex}`,
            commandName: 'sendMessage',
            contractVersion: 2,
            aggregateIndex: sourceIndex,
            aggregateVersion: 1,
            actorName: 'member',
            actorVersion: 1,
            sessionId: null,
            sessionIndex: null,
            payload: null,
          },
          ...encodeCommandOutcomeColumns({
            _tag: 'Success',
            success: null,
            finalizedAt: new Date(1000),
          }),
        }),
      );
      const started = yield* Deferred.make<void>();
      const sent: number[] = [];
      registerHistoryDelivery({
        db,
        table,
        recoveryRegistry,
        decodeRow: input =>
          restoreHistoryOutcomeRow(Schema.decodeUnknownSync(codec)(input)),
        append: row =>
          Effect.gen(function* () {
            sent.push(row.sourceIndex);
            if (sent.length === 1) {
              yield* Deferred.succeed(started, undefined);
              yield* Effect.never;
            }
          }),
      });
      yield* alarms.commitWithRecovery(
        Effect.sync(() => db.insert(table).values(rows).run()),
      );
      yield* alarms.run();
      yield* Deferred.await(started);
      yield* TestClock.adjust('30 seconds');
      expect(db.select().from(table).orderBy(table.sourceIndex).all()).toEqual(
        rows,
      );
      yield* TestClock.adjust('1 second');
      yield* alarms.run();
      yield* settled;
      expect(sent).toEqual([1, 1, 4]);
      expect(db.select().from(table).all()).toEqual([]);
    }),
);
