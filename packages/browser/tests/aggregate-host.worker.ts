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
