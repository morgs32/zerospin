import { describe, expect, it } from '@effect/vitest';
import type {
  IAggregateNodeDelivery,
  IServiceNodeDelivery,
} from '@zerospin/core/Node/types';
import * as Effect from 'effect/Effect';

import {
  openAggregatePair,
  openServicePair,
} from './fixtures/recovery/counterPair.ts';

type IDelivery = IAggregateNodeDelivery | IServiceNodeDelivery;

function holdDelta() {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  const resumed = Promise.withResolvers<IDelivery>();
  const nextDelta = Promise.withResolvers<IDelivery>();
  const views: IDelivery[] = [];
  return {
    views,
    entered: entered.promise,
    release: release.resolve,
    finished: finished.promise,
    resumed: resumed.promise,
    nextDelta: nextDelta.promise,
    sessionId: 'sesn_previous' as const,
    requests: () => [],
    async view(delivery: IDelivery) {
      views.push(delivery);
      if (delivery._tag === 'Delta') {
        if (delivery.generation > 0) return nextDelta.resolve(delivery);
        entered.resolve();
        await release.promise;
        finished.resolve();
      } else if (delivery.generation > 0) {
        resumed.resolve(delivery);
      }
    },
  };
}

for (const [name, open] of [
  ['Aggregate', openAggregatePair],
  ['Service', openServicePair],
] as const) {
  describe(`${name} subscriber disposal`, () => {
    it.effect(
      'detaches a frozen subscriber without blocking later writes or replaying its queue',
      () =>
        Effect.gen(function* () {
          const { node } = yield* open;
          yield* Effect.promise(async () => {
            const slow = holdDelta();
            const { detach, closed } = await node.subscribe(slow);
            await node.setPushPaused(true);
            await slow.entered;
            await node.setPushPaused(false);
            detach();
            await expect(closed).resolves.toEqual({ _tag: 'Detached' });
            const replacement = holdDelta();
            await node.subscribe({
              ...replacement,
              sessionId: 'sesn_replacement',
            });
            expect(replacement.views).toMatchObject([
              { _tag: 'Snapshot', metadata: { pushPaused: false } },
            ]);
            slow.release();
            await slow.finished;
            expect(slow.views.map(view => view._tag)).toEqual([
              'Snapshot',
              'Delta',
            ]);
          });
        }),
    );

    // 1. Freeze a delta. 2. Reset under the write fence. 3. Release the retired callback.
    it.effect(
      'blocks writes during reset and resumes before the old callback returns',
      () =>
        Effect.gen(function* () {
          const { node, readNode } = yield* open;
          yield* Effect.promise(async () => {
            const slow = holdDelta();
            // 1 — Keep the first generation busy across reset.
            const resets: number[] = [];
            await node.subscribe({
              ...slow,
              reset: async ({ generation }: { generation: number }) => {
                resets.push(generation);
              },
            });
            await node.setPushPaused(true);
            await slow.entered;
            const before = await readNode();
            // 2 — Only the replacement snapshot can resume writes.
            const finishReset = await node.prepareReset();
            expect(resets).toEqual([1]);
            await expect(node.setPushPaused(false)).rejects.toMatchObject({
              code: 'node-staging-blocked',
            });
            expect(await readNode()).toEqual(before);
            await finishReset(true);
            expect(await slow.resumed).toMatchObject({
              _tag: 'Snapshot',
              generation: 1,
              metadata: { pushPaused: true },
            });
            slow.release();
            await slow.finished;
            // 3 — A late callback from generation zero cannot retire the replacement.
            await node.setPushPaused(true);
            expect(await slow.nextDelta).toMatchObject({
              generation: 1,
              metadata: { pushPaused: true },
            });
            expect(slow.views).toHaveLength(4);
          });
        }),
    );

    it.effect(
      'closes without waiting on a remote view or changing storage',
      () =>
        Effect.gen(function* () {
          const { node, readNode } = yield* open;
          yield* Effect.promise(async () => {
            const slow = holdDelta();
            const { closed } = await node.subscribe(slow);
            await node.setPushPaused(true);
            await slow.entered;
            const before = await readNode();
            await node.close();
            await expect(closed).resolves.toEqual({ _tag: 'Detached' });
            await expect(node.snapshot()).rejects.toMatchObject({
              code: 'node-closed',
            });
            expect(await readNode()).toEqual(before);
            slow.release();
            await slow.finished;
            expect(slow.views).toHaveLength(2);
          });
        }),
    );
  });
}
