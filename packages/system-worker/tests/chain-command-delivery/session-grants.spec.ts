import { expect, it } from '@effect/vitest';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import * as Effect from 'effect/Effect';
import { vi } from 'vitest';

import { admitFromAggregateNodeTx } from '../../src/AggregateChain/admitFromAggregateNode/admitFromAggregateNodeTx.ts';
import { aggregateChainDbConfig } from '../../src/AggregateChain/aggregateChainDbConfig.ts';
import {
  applySessionAccessTx,
  readCurrentSessionGrant,
} from '../../src/AggregateChain/applySessionAccessTx.ts';
import { registerAggregateNodeTx } from '../../src/AggregateChain/registerAggregateNodeTx.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

const { commandProgress, sessionGrants, nodeProducers } =
  aggregateChainDbConfig.schema;
const key = {
  systemId: 'system',
  aggregateName: 'organization',
  aggregateId: 'org_north',
};
const carol = { actorName: 'member', userId: 'carol' };
const open = {
  ...carol,
  expectedGrantId: null,
  freshOpen: true,
  accessSince: new Date(100),
};

const provisionChain = Effect.gen(function* () {
  const db = yield* makeProvisionedInMemorySqljsDb({
    dbConfig: aggregateChainDbConfig,
  });
  db.insert(commandProgress)
    .values({
      singleton: 1,
      aggregateName: key.aggregateName,
      admittedThroughIndex: 7,
      finalizedThroughIndex: 4,
      compactedThroughIndex: 0,
    })
    .run();
  return db;
});

it.effect(
  'only an authorized open establishes the shared grant at the finalized prefix',
  () =>
    Effect.gen(function* () {
      const db = yield* provisionChain;
      expect(
        yield* applySessionAccessTx(db, { ...open, freshOpen: false }),
      ).toBeNull();
      expect(
        yield* applySessionAccessTx(db, { ...open, accessSince: null }),
      ).toBeNull();
      expect(yield* readCurrentSessionGrant({ db, ...carol })).toBeUndefined();
      const seed = yield* applySessionAccessTx(db, open);
      expect(seed).toEqual({
        ...carol,
        grantId: expect.any(String),
        accessSince: new Date(100),
        startedAt: 4,
      });
      const bob = yield* applySessionAccessTx(db, { ...open, userId: 'bob' });
      const check = {
        ...open,
        expectedGrantId: seed!.grantId,
        freshOpen: false,
      };
      db.update(commandProgress).set({ finalizedThroughIndex: 5 }).run();
      // Two first opens observed no grant before either access check returned.
      expect(
        yield* applySessionAccessTx(db, {
          ...open,
          accessSince: new Date(100),
        }),
      ).toEqual(seed);
      expect(
        yield* applySessionAccessTx(db, {
          ...check,
          accessSince: new Date(100),
        }),
      ).toEqual(seed);
      expect(
        yield* Effect.result(
          applySessionAccessTx(db, { ...check, accessSince: undefined }),
        ),
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'session-grant-unavailable' },
      });
      expect(yield* readCurrentSessionGrant({ db, ...carol })).toEqual(seed);

      const fresh = yield* applySessionAccessTx(db, {
        ...check,
        freshOpen: true,
        accessSince: new Date(101),
      });
      expect(fresh?.grantId).not.toBe(seed!.grantId);
      expect(fresh?.startedAt).toBe(5);
      // Answers from before either open cannot revoke or replace the new grant.
      expect(yield* applySessionAccessTx(db, open)).toBeNull();
      expect(
        yield* applySessionAccessTx(db, { ...check, freshOpen: true }),
      ).toBeNull();
      expect(
        yield* applySessionAccessTx(db, { ...check, accessSince: null }),
      ).toBeNull();
      expect(yield* readCurrentSessionGrant({ db, ...carol })).toEqual(fresh);

      expect(
        yield* applySessionAccessTx(db, {
          ...check,
          expectedGrantId: fresh!.grantId,
          accessSince: null,
        }),
      ).toBeNull();
      expect(db.select().from(sessionGrants).all()).toEqual([bob]);
    }),
);

it.effect(
  'a replaced grant cannot register or admit from an old Node on either release',
  () =>
    Effect.gen(function* () {
      const db = yield* provisionChain;
      const seed = yield* applySessionAccessTx(db, open);
      const grantId = seed!.grantId;
      const binding = {
        nodeId: 'node_carol',
        aggregateVersion: 1,
        sessionName: 'web',
        actorName: carol.actorName,
        actorVersion: 1,
        claims: { userId: carol.userId },
      };
      yield* registerAggregateNodeTx(db, { ...binding, grantId, create: true });
      const second = { ...binding, nodeId: 'node_second', aggregateVersion: 2 };
      yield* registerAggregateNodeTx(db, { ...second, grantId, create: true });

      const changed = {
        ...open,
        expectedGrantId: grantId,
        accessSince: new Date(101),
      };
      expect(
        yield* applySessionAccessTx(db, { ...changed, freshOpen: false }),
      ).toBeNull();
      expect(yield* readCurrentSessionGrant({ db, ...carol })).toBeUndefined();
      const fresh = yield* applySessionAccessTx(db, {
        ...changed,
        expectedGrantId: null,
      });
      expect(fresh?.grantId).not.toBe(grantId);
      expect(fresh?.startedAt).toBe(seed!.startedAt);
      expect(
        yield* Effect.result(
          registerAggregateNodeTx(db, { ...second, grantId, create: false }),
        ),
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'session-access-revoked' },
      });

      const command = {
        ...binding,
        aggregateName: key.aggregateName,
        aggregateId: key.aggregateId,
        kind: 'actor' as const,
        commandName: 'send',
        contractVersion: 1,
        payload: '{}',
        pushIndex: 1,
      };
      for (const presented of [grantId, fresh!.grantId]) {
        expect(
          yield* Effect.result(
            admitFromAggregateNodeTx(db, {
              key,
              grantId: presented,
              entries: [{ command, registered: undefined }],
            }),
          ),
        ).toMatchObject({
          _tag: 'Failure',
          failure: { code: 'session-access-revoked' },
        });
      }
      expect(
        db.select().from(commandProgress).get()?.admittedThroughIndex,
      ).toBe(7);
      expect(db.select().from(nodeProducers).all()).toMatchObject([
        { grantId, lastPushIndex: 0, lastCommandId: null },
        { grantId, lastPushIndex: 0, lastCommandId: null },
      ]);
    }),
);
