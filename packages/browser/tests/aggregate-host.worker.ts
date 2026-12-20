import { AggregateBrowserSessionApi } from '@zerospin/browser/AggregateNode/AggregateBrowserSessionApi';
import { makeSharedWorker } from '@zerospin/browser/makeSharedWorker';
import { AggregateNode } from '@zerospin/core/AggregateNode/AggregateNode';
import type { IAggregateNodeStream } from '@zerospin/core/Node/types';

import {
  definition,
  installAggregateRecoveryBackend,
  installHandoffBarriers,
  sqliteWasmUrl,
  standaloneDefinition,
} from './aggregate-host.browser.ts';

const workerName: unknown = Reflect.get(globalThis, 'name');
const scenario = new URL(import.meta.url).searchParams;
const isolation = scenario.get('isolation');
if (isolation) {
  const channel = new BroadcastChannel(isolation);
  const release = Promise.withResolvers<void>();
  const events: string[] = [];
  channel.onmessage = ({ data }) => {
    if (data === 'release') release.resolve();
    if (data === 'report') channel.postMessage(events);
  };
  const { subscribe } = AggregateNode.prototype;
  let first = true;
  AggregateNode.prototype.subscribe = function (subscriber, signal) {
    const slow = first;
    first = false;
    return subscribe.call(
      this,
      {
        ...subscriber,
        async view(delivery) {
          if (delivery._tag === 'Snapshot') {
            if (delivery.nodeIndex) {
              events.push(
                `${slow ? 'slow' : 'fast'} snapshot ${delivery.nodeIndex}`,
              );
            }
          } else if (slow && delivery.delta.upserted.length) {
            if (delivery.nodeIndex === 1) {
              events.push('held');
              await release.promise;
            } else if (delivery.nodeIndex === 5) {
              const result = await subscriber.view({
                ...delivery,
                afterNodeIndex: 3,
              });
              if (result === 'gap') events.push('gap');
              return result;
            }
          }
          return subscriber.view(delivery);
        },
      },
      signal,
    );
  };
}
if (scenario.has('hold-staged')) {
  const getSubscriber =
    AggregateBrowserSessionApi.prototype.getStagedCommandSubscriber;
  AggregateBrowserSessionApi.prototype.getStagedCommandSubscriber = function (
    input: unknown,
  ) {
    const subscriber = getSubscriber.call(this, input);
    const receive = subscriber.receive.bind(subscriber);
    // Capnweb exposes prototype methods, never own RpcTarget properties.
    Object.defineProperty(Object.getPrototypeOf(subscriber), 'receive', {
      value: async (commands: unknown) => {
        const gates = await caches.open('zerospin-test-journal-handoff');
        const gateUrl = new URL(
          `/__zerospin-test__/journal-handoff/${encodeURIComponent(String(input))}`,
          globalThis.location.origin,
        );
        if (await gates.match(gateUrl)) {
          // This old call never forwards, even after the next document removes the gate.
          return new Promise<never>(() => undefined);
        }
        return receive(commands);
      },
    });
    return subscriber;
  };
}
if (
  typeof workerName === 'string' &&
  workerName.startsWith('/zerospin/standalone/')
) {
  makeSharedWorker({ sessionDefinition: standaloneDefinition, sqliteWasmUrl });
} else {
  installHandoffBarriers<IAggregateNodeStream>(AggregateNode.prototype);
  installAggregateRecoveryBackend(scenario.has('finalize'));
  makeSharedWorker({
    sessionDefinition: definition,
    sqliteWasmUrl,
    async onAggregateAccessDenied(scope) {
      if (!scope.apiUrl.includes('-access-')) return;
      const files = await caches.open('zerospin-actor-files');
      await files.delete(
        scope.apiUrl + '/' + scope.userId + '/' + scope.aggregateId,
      );
      const cache = await caches.open('zerospin-actor-cleanup');
      await cache.put(scope.apiUrl, new Response(JSON.stringify(scope)));
    },
  });
}
