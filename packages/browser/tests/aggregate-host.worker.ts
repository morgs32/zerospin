import { AggregateBrowserSessionApi } from '@zerospin/browser/AggregateNode/AggregateBrowserSessionApi';
import { makeSharedWorker } from '@zerospin/browser/makeSharedWorker';
import { AggregateNode } from '@zerospin/core/AggregateNode/AggregateNode';
import type { IAggregateNodeStream } from '@zerospin/core/Node/types';

import {
  counterFinalization,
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
  const transport = Promise.withResolvers<void>();
  const events: string[] = [];
  channel.onmessage = ({ data }) => {
    if (data === 'release') release.resolve();
    if (data === 'return') transport.resolve();
    if (data === 'report') channel.postMessage(events);
  };
  const { accept, subscribe } = AggregateNode.prototype;
  let holdingReturn = false;
  AggregateNode.prototype.accept = async function (command, ...args) {
    const firstSubmission = !holdingReturn;
    holdingReturn = true;
    const allocation = await accept.call(this, command, ...args);
    if (firstSubmission) await transport.promise;
    return allocation;
  };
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
            if (delivery.pushIndex) {
              events.push(
                `${slow ? 'slow' : 'fast'} snapshot ${delivery.pushIndex}`,
              );
            }
          } else if (slow && delivery.delta.upserted.length) {
            if (delivery.pushIndex === 1) {
              events.push('held');
              channel.postMessage('held');
              await release.promise;
            } else if (delivery.pushIndex === 6) {
              const result = await subscriber.view({
                ...delivery,
                afterNodeIndex: delivery.afterNodeIndex - 2,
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
  installAggregateRecoveryBackend(
    counterFinalization(scenario),
    !scenario.has('empty'),
    { submissions: scenario.has('submissions') },
  );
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
