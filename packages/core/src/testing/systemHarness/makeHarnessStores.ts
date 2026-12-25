import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Semaphore from 'effect/Semaphore';

import { makeResourceDbConfig } from '../../drizzle/make/makeDbConfig/makeDbConfig.ts';
import type { ISystem } from '../../system/types.ts';

import type { IHarnessOwner, IHarnessOwnerStore } from './executionTypes.ts';
import { openHarnessDb } from './openHarnessDb.ts';
import type { ISystemHarnessCommand } from './types.ts';

/** Own one scoped resource database for each exact registered owner/release. */
export const makeHarnessStores = Effect.fn('makeHarnessStores')(function* (
  system: ISystem,
) {
  const stores = new Map<string, IHarnessOwnerStore>();
  const acquisition = yield* Semaphore.make(1);

  const open = (owner: IHarnessOwner) =>
    acquisition.withPermits(1)(
      Effect.gen(function* () {
        const chain =
          owner.kind === 'aggregate'
            ? [owner.release.name, owner.aggregateId]
            : [owner.release.name];
        const key = JSON.stringify([...chain, owner.release.version]);
        const existing = stores.get(key);
        if (existing) return existing;
        const db = yield* openHarnessDb(
          makeResourceDbConfig({ models: owner.release.models }),
        );
        const store: IHarnessOwnerStore = {
          ...owner,
          chainAddress: JSON.stringify(chain),
          db,
          execution: Semaphore.makeUnsafe(1),
          agentProgress: new Map(),
        };
        stores.set(key, store);
        return store;
      }),
    );

  const forAggregate = (address: {
    aggregateName: string;
    aggregateVersion: number;
    aggregateId: string;
  }) => {
    const release =
      system.aggregates[address.aggregateName]?.releases?.[
        address.aggregateVersion
      ];
    if (release === undefined || !address.aggregateId) {
      return Effect.fail(
        makeZerospinError('system-harness-owner-unregistered'),
      );
    }
    return open({
      kind: 'aggregate',
      release,
      aggregateId: address.aggregateId,
    });
  };

  const forService = (address: {
    serviceName: string;
    serviceVersion: number;
  }) => {
    const release =
      system.services[address.serviceName]?.releases?.[address.serviceVersion];
    if (release === undefined) {
      return Effect.fail(
        makeZerospinError('system-harness-owner-unregistered'),
      );
    }
    return open({
      kind: 'service',
      release,
    });
  };

  const forCommand = (command: ISystemHarnessCommand) =>
    'aggregateName' in command ? forAggregate(command) : forService(command);

  return {
    forAggregate,
    forService,
    forCommand,
    list: () => Array.from(stores.values()),
  };
});
