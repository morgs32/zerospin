import { describe, expect, it } from '@effect/vitest';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { aggregateChainDbConfig } from '../../src/AggregateChain/aggregateChainDbConfig.js';
import { appendAggregateCommand } from '../../src/AggregateChain/appendAggregateCommand.js';
import { readAdmittedAggregateCommand } from '../../src/AggregateChain/readAdmittedAggregateCommand.js';
import { recordOriginalCommandOutcomeTx as recordAggregate } from '../../src/AggregateChain/recordOriginalCommandOutcomeTx.js';
import { appendServiceCommand } from '../../src/ServiceChain/appendServiceCommand.js';
import { readServiceCommandOccurrence } from '../../src/ServiceChain/readServiceCommandOccurrence.js';
import { recordOriginalCommandOutcomeTx as recordService } from '../../src/ServiceChain/recordOriginalCommandOutcomeTx.js';
import { serviceChainDbConfig } from '../../src/ServiceChain/serviceChainDbConfig.js';

const input = {
  kind: 'system',
  origin: 'system',
  commandName: 'record',
  contractVersion: 1,
  payload: '{}',
} as const;
const evaluation = {
  dispositionChainHash: 'a'.repeat(64),
  operations: [],
} as const;
const pending = { disposition: null, result: null, finalizedAt: null };
const outcome = {
  _tag: 'Success',
  success: null,
  finalizedAt: new Date(1234),
} as const;
const finalized = { disposition: 'Success', result: 'null', finalizedAt: 1234 };

describe('Chain original outcome atomicity', () => {
  it.effect(
    'rolls back the Aggregate tuple when progress cannot commit and preserves its exact retry',
    () =>
      Effect.gen(function* () {
        const db = yield* makeProvisionedInMemorySqljsDb({
          dbConfig: aggregateChainDbConfig,
        });
        const { commands, commandProgress } = aggregateChainDbConfig.schema;
        const key = { aggregateName: 'account', aggregateId: 'acc_original' };
        db.insert(commandProgress)
          .values({
            singleton: 1,
            aggregateName: key.aggregateName,
            admittedThroughIndex: 0,
            finalizedThroughIndex: 0,
            compactedThroughIndex: 0,
          })
          .run();
        const admitted = db.transaction(tx =>
          Effect.runSync(
            appendAggregateCommand(tx, {
              ...input,
              ...key,
              aggregateVersion: 1,
            }),
          ),
        );
        const command = { ...admitted, ...evaluation, outcome };
        const read = () => db.select().from(commands).get()!;
        expect(read()).toMatchObject(pending);
        db.run(
          sql`CREATE TRIGGER block_finalize BEFORE UPDATE OF finalizedThroughIndex ON commandProgress BEGIN SELECT RAISE(ABORT, 'blocked'); END`,
        );
        expect(() => recordAggregate(db, [1], [command], key)).toThrow();
        expect(read()).toMatchObject(pending);
        expect(
          db.select().from(commandProgress).get()?.finalizedThroughIndex,
        ).toBe(0);
        db.run(sql`DROP TRIGGER block_finalize`);
        recordAggregate(db, [1], [command], key);
        recordAggregate(db, [1], [command], key);
        expect(read()).toMatchObject(finalized);
        expect(readAdmittedAggregateCommand(read(), key)).toEqual({
          ...admitted,
          outcome,
        });
        expect(() =>
          recordAggregate(
            db,
            [1],
            [
              {
                ...command,
                outcome: { ...outcome, finalizedAt: new Date(1235) },
              },
            ],
            key,
          ),
        ).toThrow();
        expect(read()).toMatchObject(finalized);
      }),
  );

  it.effect(
    'rolls back the Service tuple when progress cannot commit and preserves its exact retry',
    () =>
      Effect.gen(function* () {
        const db = yield* makeProvisionedInMemorySqljsDb({
          dbConfig: serviceChainDbConfig,
        });
        const { commands, finalizedPosition } = serviceChainDbConfig.schema;
        const key = { serviceName: 'reservations' };
        const admitted = db.transaction(tx =>
          Effect.runSync(
            appendServiceCommand(tx, { ...input, ...key, serviceVersion: 1 }),
          ),
        );
        const command = { ...admitted, ...evaluation, outcome };
        const read = () => db.select().from(commands).get()!;
        expect(read()).toMatchObject(pending);
        db.run(
          sql`CREATE TRIGGER block_finalize BEFORE INSERT ON finalizedPosition BEGIN SELECT RAISE(ABORT, 'blocked'); END`,
        );
        expect(() => recordService(db, [1], [command], key)).toThrow();
        expect(read()).toMatchObject(pending);
        expect(db.select().from(finalizedPosition).get()).toBeUndefined();
        db.run(sql`DROP TRIGGER block_finalize`);
        recordService(db, [1], [command], key);
        recordService(db, [1], [command], key);
        expect(read()).toMatchObject(finalized);
        expect(readServiceCommandOccurrence(read(), key)).toEqual({
          ...admitted,
          outcome,
        });
        expect(() =>
          recordService(
            db,
            [1],
            [{ ...command, outcome: { ...outcome, success: 5 } }],
            key,
          ),
        ).toThrow();
        expect(read()).toMatchObject(finalized);
      }),
  );
});
