import { readFileSync } from 'node:fs';

import { describe, expect, it } from '@effect/vitest';
import SQLiteESMFactory from '@livestore/wa-sqlite/dist/wa-sqlite.mjs';
import { AggregateNode } from '@zerospin/core/AggregateNode/AggregateNode';
import {
  aggregateNodeCommands,
  aggregateNodeMetadata,
} from '@zerospin/core/AggregateNode/aggregateNodeTables';
import { makeAggregateNodeOptimisticView } from '@zerospin/core/AggregateNode/makeAggregateNodeOptimisticView';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { makeInMemorySQLite3 } from '@zerospin/core/drizzle/make/makeInMemorySQLite3/makeInMemorySQLite3';
import type {
  IAggregateNodeDelivery,
  IServiceNodeDelivery,
} from '@zerospin/core/Node/types';
import { makeServiceNodeOptimisticView } from '@zerospin/core/ServiceNode/makeServiceNodeOptimisticView';
import { ServiceNode } from '@zerospin/core/ServiceNode/ServiceNode';
import {
  serviceNodeCommands,
  serviceNodeMetadata,
} from '@zerospin/core/ServiceNode/serviceNodeTables';
import { makeServiceSessionDefinition } from '@zerospin/core/serviceSession/make/makeServiceSessionDefinition';
import { makeServiceSessionLock } from '@zerospin/core/serviceSession/make/makeServiceSessionLock';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import type { ISystem } from '@zerospin/core/system/types';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { openTestDb } from '../../../tests/support/openTestDb.ts';

import { nodeDb } from './nodeDb.ts';

const wasmBinary = readFileSync(
  new URL(import.meta.resolve('@livestore/wa-sqlite/dist/wa-sqlite.wasm')),
);
const openMemory = () =>
  makeInMemorySQLite3(() => SQLiteESMFactory({ wasmBinary }));
function makeHold() {
  return {
    entered: Promise.withResolvers<void>(),
    release: Promise.withResolvers<void>(),
    finished: Promise.withResolvers<void>(),
    completed: false,
  };
}

/*
 * 1. Detach a subscriber while a pause update is in flight.
 * 2. Reset its replacement during delivery and resume with a new generation.
 * 3. Close while the next callback is still running.
 */
function verifyDisposalFences(
  node: AggregateNode | ServiceNode,
  readStorage: () => Promise<unknown>,
) {
  return Effect.gen(function* () {
    const pauseHold = makeHold();
    const resetViewHold = makeHold();
    const closeViewHold = makeHold();
    yield* Effect.addFinalizer(() =>
      Effect.promise(async () => {
        for (const hold of [pauseHold, resetViewHold, closeViewHold]) {
          hold.release.resolve();
        }
        await node.close();
      }),
    );
    yield* Effect.promise(async () => {
      // 1 — The pending pause update must release the SQL gate.
      const oldViews: (IAggregateNodeDelivery | IServiceNodeDelivery)[] = [];
      const { detach } = await node.subscribe({
        sessionId: 'sesn_previous',
        requests: () => [],
        view: async (
          delivery: IAggregateNodeDelivery | IServiceNodeDelivery,
        ) => {
          oldViews.push(delivery);
          if (delivery._tag === 'Delta') {
            pauseHold.entered.resolve();
            await pauseHold.release.promise;
            pauseHold.completed = true;
            pauseHold.finished.resolve();
          }
        },
      });
      expect(oldViews).toHaveLength(1);
      await node.setPushPaused(true);
      await pauseHold.entered.promise;
      await node.setPushPaused(false);
      detach();
      const replacementViews: (
        | IAggregateNodeDelivery
        | IServiceNodeDelivery
      )[] = [];
      const resetDelivered = Promise.withResolvers<
        IAggregateNodeDelivery | IServiceNodeDelivery
      >();
      let nextViewHold: ReturnType<typeof makeHold> | undefined;
      let resetCount = 0;
      await node.subscribe({
        sessionId: 'sesn_replacement',
        requests: () => [],
        reset: async () => {
          resetCount += 1;
        },
        view: async (
          delivery: IAggregateNodeDelivery | IServiceNodeDelivery,
        ) => {
          replacementViews.push(delivery);
          const hold = nextViewHold;
          nextViewHold = undefined;
          if (hold !== undefined) {
            hold.entered.resolve();
            await hold.release.promise;
            hold.completed = true;
            hold.finished.resolve();
          } else if (resetCount > 0) {
            resetDelivered.resolve(delivery);
          }
        },
      });
      expect(pauseHold.completed).toBe(false);
      expect(replacementViews).toHaveLength(1);
      expect(replacementViews[0]!.metadata.pushPaused).toBe(false);
      pauseHold.release.resolve();
      await pauseHold.finished.promise;

      // 2 — Reset retires the old delivery epoch without waiting for its callback to finish.
      nextViewHold = resetViewHold;
      await node.setPushPaused(true);
      await resetViewHold.entered.promise;
      const finishReset = await node.prepareReset();
      expect(resetCount).toBe(1);
      expect(resetViewHold.completed).toBe(false);
      await expect(node.setPushPaused(false)).rejects.toMatchObject({
        code: 'node-staging-blocked',
      });
      await finishReset(true);
      const resumed = await resetDelivered.promise;
      expect(resumed).toMatchObject({
        _tag: 'Snapshot',
        generation: 1,
        metadata: { pushPaused: true },
      });
      expect(resetViewHold.completed).toBe(false);
      expect(replacementViews).toHaveLength(3);
      resetViewHold.release.resolve();
      await resetViewHold.finished.promise;

      // 3 — Close joins local tasks but does not wait for an already-invoked remote view.
      nextViewHold = closeViewHold;
      await node.setPushPaused(true);
      await closeViewHold.entered.promise;
      const beforeClose = await readStorage();
      await node.close();
      expect(closeViewHold.completed).toBe(false);
      expect(await readStorage()).toEqual(beforeClose);
      await expect(node.snapshot()).rejects.toMatchObject({
        code: 'node-closed',
      });
      closeViewHold.release.resolve();
      await closeViewHold.finished.promise;
      expect(oldViews).toHaveLength(2);
      expect(replacementViews).toHaveLength(4);
    });
  });
}

describe('Real Node subscriber disposal and reset fences', () => {
  it.effect(
    'Aggregate retires slow deliveries across detach, reset and close',
    () =>
      Effect.gen(function* () {
        const definition = makeAggregateSessionDefinition<ISystem>()({
          systemName: 'disposal',
          aggregateName: 'account',
          aggregateVersion: 1,
          actorName: 'member',
          actorVersion: 1,
          sessionName: 'disposal',
          claimsSchema: Schema.Struct({ aggregateId: Schema.String }),
          models: {},
          contracts: {},
        });
        const storage = yield* openTestDb({});
        const context = yield* Effect.context<never>();
        const view = yield* Effect.promise(() =>
          makeAggregateNodeOptimisticView({
            sessionDefinition: definition,
            openMemory,
            runSync: Effect.runSyncWith(context),
          }),
        );
        const node = new AggregateNode(
          nodeDb(storage.db.$client),
          {
            identity: {
              apiUrl: 'https://disposal.example',
              publishableKey: 'pub_disposal',
              systemName: 'disposal',
              aggregateName: 'account',
              aggregateVersion: 1,
              aggregateId: 'account',
              actorName: 'member',
              actorVersion: 1,
              sessionName: 'disposal',
              claims: { aggregateId: 'account' },
              definitionHash: 'disposal',
            },
            lock: makeAggregateSessionLock(definition),
          },
          view,
          definition,
        );
        yield* Effect.promise(() => node.initialize());
        yield* Effect.promise(() =>
          node.initializeBaseline({
            aggregateIndex: 0,
            dispositionChainHash: '0'.repeat(64),
            resolvedThrough: 0,
            resources: [],
          }),
        );
        yield* verifyDisposalFences(node, () =>
          Promise.all([
            node.db.select().from(aggregateNodeCommands),
            node.db.select().from(aggregateNodeMetadata),
          ]),
        );
      }),
  );

  it.effect(
    'Service retires slow deliveries across detach, reset and close',
    () =>
      Effect.gen(function* () {
        const definition = makeServiceSessionDefinition({
          systemName: 'disposal',
          serviceName: 'account',
          serviceVersion: 1,
          actorName: 'member',
          actorVersion: 1,
          sessionName: 'disposal',
          claimsSchema: Schema.Struct({}),
          models: {},
          contracts: {},
        });
        const storage = yield* openTestDb({});
        const context = yield* Effect.context<never>();
        const view = yield* Effect.promise(() =>
          makeServiceNodeOptimisticView({
            sessionDefinition: definition,
            openMemory,
            runSync: Effect.runSyncWith(context),
          }),
        );
        const node = new ServiceNode(
          nodeDb(storage.db.$client),
          {
            identity: {
              apiUrl: 'https://disposal.example',
              publishableKey: 'pub_disposal',
              systemName: 'disposal',
              serviceName: 'account',
              serviceVersion: 1,
              actorName: 'member',
              actorVersion: 1,
              sessionName: 'disposal',
              claims: {},
              definitionHash: 'disposal',
            },
            lock: makeServiceSessionLock(definition),
          },
          view,
          definition,
        );
        yield* Effect.promise(() => node.initialize());
        yield* Effect.promise(() =>
          node.initializeBaseline({
            serviceIndex: 0,
            dispositionChainHash: '0'.repeat(64),
            resolvedThrough: 0,
            resources: [],
          }),
        );
        yield* verifyDisposalFences(node, () =>
          Promise.all([
            node.db.select().from(serviceNodeCommands),
            node.db.select().from(serviceNodeMetadata),
          ]),
        );
      }),
  );
});
