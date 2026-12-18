import { expect, it } from '@effect/vitest';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import * as Effect from 'effect/Effect';

import { aggregateChainDbConfig } from '../../src/AggregateChain/aggregateChainDbConfig.ts';
import { appendAggregateCommand } from '../../src/AggregateChain/appendAggregateCommand.ts';
import { grantForSession } from '../../src/AggregateChain/grantForSession.ts';
import { recordOriginalCommandOutcomeTx } from '../../src/AggregateChain/recordOriginalCommandOutcomeTx.ts';

it.effect(
  'original execution cuts off the seed grant across releases and regrant never restores its authority',
  () =>
    Effect.gen(function* () {
      const db = yield* makeProvisionedInMemorySqljsDb({
        dbConfig: aggregateChainDbConfig,
      });
      const key = { aggregateName: 'organization', aggregateId: 'org_north' };
      const member = { actorName: 'member', userId: 'carol' };
      const other = { ...member, userId: 'bob' };
      const seed = grantForSession(db, member);
      const bob = grantForSession(db, other);
      expect(grantForSession(db, member)).toEqual(seed);
      db.insert(aggregateChainDbConfig.schema.commandProgress)
        .values({
          singleton: 1,
          aggregateName: key.aggregateName,
          admittedThroughIndex: 0,
          finalizedThroughIndex: 0,
          compactedThroughIndex: 0,
        })
        .run();
      const removal = db.transaction(tx =>
        Effect.runSync(
          appendAggregateCommand(tx, {
            kind: 'system',
            ...key,
            aggregateVersion: 2,
            commandName: 'remove',
            contractVersion: 1,
            payload: '{}',
          }),
        ),
      );
      const outcome = {
        result: { _tag: 'Success' as const, success: null },
        finalizedAt: new Date(),
      };
      const removed = {
        ...removal,
        outcome,
        dispositionChainHash: 'a'.repeat(64),
        operations: [],
        sessionAccessChanges: [{ ...member, allowed: false }],
      };
      recordOriginalCommandOutcomeTx(db, [1], [removed], key);
      recordOriginalCommandOutcomeTx(db, [1], [removed], key);
      expect(grantForSession(db, member)).toMatchObject({
        grantId: seed.grantId,
        endedAt: 1,
      });
      const rejoin = db.transaction(tx =>
        Effect.runSync(
          appendAggregateCommand(tx, {
            kind: 'system',
            ...key,
            aggregateVersion: 1,
            commandName: 'add',
            contractVersion: 1,
            payload: '{}',
          }),
        ),
      );
      recordOriginalCommandOutcomeTx(
        db,
        [2],
        [
          {
            ...rejoin,
            outcome,
            dispositionChainHash: 'b'.repeat(64),
            operations: [],
            sessionAccessChanges: [{ ...member, allowed: true }],
          },
        ],
        key,
      );
      const fresh = grantForSession(db, member);
      expect(fresh.grantId).not.toBe(seed.grantId);
      expect(fresh).toMatchObject({ startedAt: 2, endedAt: null });
      expect(
        grantForSession(db, { ...member, grantId: seed.grantId }).endedAt,
      ).toBe(1);
      expect(grantForSession(db, other)).toEqual(bob);
    }),
);
