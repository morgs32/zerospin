import { expect, it } from '@effect/vitest';
import { AggregateNode } from '@zerospin/core/AggregateNode/AggregateNode';
import { makeAggregateNodeOptimisticView } from '@zerospin/core/AggregateNode/makeAggregateNodeOptimisticView';
import { aggregateCheckpointView } from '@zerospin/core/aggregateSession/aggregateCheckpointView';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import type { ISystem } from '@zerospin/core/system/types';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { openMemory, openTestDb } from '../../../tests/support/openTestDb.ts';

import { nodeDb } from './nodeDb.ts';

it.effect(
  'keeps Aggregate pushes blocked until an authenticated snapshot repair commits',
  () =>
    Effect.gen(function* () {
      const { db } = yield* openTestDb({});
      const sessionDefinition = makeAggregateSessionDefinition<ISystem>()({
        identity: makeIdentity({ memberId: primitives.text() }),
        systemName: 'repair',
        aggregateName: 'account',
        aggregateVersion: 1,
        actorName: 'member',
        actorVersion: 1,
        sessionName: 'member',
        contracts: {},
        models: {},
      });
      const lock = makeAggregateSessionLock(sessionDefinition);
      const identity = {
        systemName: 'repair',
        aggregateName: 'account',
        aggregateVersion: 1,
        aggregateId: 'acct_repair',
        actorName: 'member',
        actorVersion: 1,
        sessionName: 'member',
        apiUrl: 'https://repair.example',
        publishableKey: 'pub_repair',
        definitionHash: 'repair',
        claims: {
          aggregateId: 'acct_repair',
          identity: { memberId: 'member' },
          identityBindings: {},
          projection: {},
        },
      };
      const context = yield* Effect.context<never>();
      const optimisticView = yield* Effect.promise(() =>
        makeAggregateNodeOptimisticView({
          sessionDefinition,
          openMemory,
          runSync: Effect.runSyncWith(context),
        }),
      );
      let failCommit = false;
      const node = new AggregateNode(
        nodeDb(db.$client, query => {
          if (failCommit && query === 'COMMIT') {
            throw Object.assign(new Error('SQLite busy'), { code: 5 });
          }
        }),
        { identity, lock },
        optimisticView,
        sessionDefinition,
      );
      yield* Effect.addFinalizer(() => Effect.promise(() => node.close()));
      yield* Effect.promise(async () => {
        const { nodeId } = await node.initializePagedStorage();
        await node.authenticated(identity);
        const from = {
          aggregateIndex: 1,
          dispositionChainHash: '1'.repeat(64),
        };
        const through = {
          aggregateIndex: 2,
          dispositionChainHash: '2'.repeat(64),
        };
        let head = from;
        const attachment = {
          identity,
          lock,
          nodeId,
          assertCurrent: () => undefined,
          async readResourceChanges() {
            return {
              checkpoint: head,
              view: aggregateCheckpointView('a'.repeat(64), head),
              cursor: null,
              rows: [],
            };
          },
          async readPushResolutions({ through }: { through: number }) {
            return { through, resolutions: [], hasMore: false };
          },
        };
        await node.reconcile(attachment);
        head = through;
        failCommit = true;
        await expect(
          node.receiveRange(attachment, {
            range: { from, through, delta: { upserted: [], deleted: [] } },
            view: aggregateCheckpointView('a'.repeat(64), through),
            resolutions: [],
          }),
        ).rejects.toThrow();
        expect((await node.synchronizationProgress()).metadata).toMatchObject(
          from,
        );
        await node.requireFreshConfirmedView(() => true);
        await expect(node.reconcile(attachment)).rejects.toThrow();
        await expect(node.nextPush()).rejects.toMatchObject({
          code: 'node-push-blocked',
        });
        expect(node.status().failure?.code).toBe('node-persistence-failed');

        failCommit = false;
        await node.reconcile(attachment);
        expect((await node.synchronizationProgress()).metadata).toMatchObject(
          through,
        );
        expect(node.status()).toMatchObject({
          blockedWork: false,
          failure: null,
        });
        expect(await node.nextPush()).toBeNull();
      });
    }),
);
