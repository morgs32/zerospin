import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Semaphore from 'effect/Semaphore';

import { makeResourceDbConfig } from '../../drizzle/make/makeDbConfig/makeDbConfig.ts';
import { readEnrolledSelection } from '../../models/reads/readActorSelection.ts';
import { resolveModels } from '../../models/selectionModels.ts';
import { makeSystemSpec } from '../../system/make/makeSystemSpec.ts';
import {
  getAggregateSelectionSubscriptions,
  getServiceSelectionSubscriptions,
} from '../../system/selectionSubscriptions.ts';
import type { ISystem } from '../../system/types.ts';

import type {
  IHarnessOwner,
  IHarnessOwnerStore,
  IQueuedHarnessWork,
} from './executionTypes.ts';
import { openHarnessDb } from './openHarnessDb.ts';
import type { ISystemHarnessCommand } from './types.ts';

/** Own one scoped resource database for each exact registered owner/release. */
export const makeHarnessStores = Effect.fn('makeHarnessStores')(
  function* (props: { system: ISystem; queue: IQueuedHarnessWork[] }) {
    const { system, queue } = props;
    const spec = makeSystemSpec({ system });
    const stores = new Map<string, IHarnessOwnerStore>();
    const acquisition = yield* Semaphore.make(1);

    const createStore = (owner: IHarnessOwner) =>
      Effect.gen(function* () {
        const chain =
          owner.kind === 'aggregate'
            ? [owner.release.name, owner.aggregateId]
            : [owner.release.name];
        const db = yield* openHarnessDb(
          makeResourceDbConfig(resolveModels(owner.release)),
        );
        const store: IHarnessOwnerStore = {
          ...owner,
          chainAddress: JSON.stringify(chain),
          db,
          execution: Semaphore.makeUnsafe(1),
          agentProgress: new Map(),
          subscriptions: [],
        };
        return store;
      });

    // Store acquisition already owns the permit. An Aggregate opening its
    // source must be able to reuse or create the Service without reentering.
    const openService = (address: {
      serviceName: string;
      serviceVersion: number;
    }) =>
      Effect.gen(function* () {
        const { serviceName, serviceVersion } = address;
        const release = system.services[serviceName]?.releases[serviceVersion];
        if (!release) {
          return yield* makeZerospinError('system-harness-owner-unregistered');
        }
        const key = JSON.stringify([serviceName, serviceVersion]);
        const existing = stores.get(key);
        if (existing) return existing;
        const store = yield* createStore({ kind: 'service', release });
        stores.set(key, store);
        return store;
      });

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
      return acquisition.withPermits(1)(
        Effect.gen(function* () {
          const { aggregateName, aggregateId, aggregateVersion } = address;
          const id = JSON.stringify([
            aggregateName,
            aggregateId,
            aggregateVersion,
          ]);
          const existing = stores.get(id);
          if (existing) return existing;

          const store = yield* createStore({
            kind: 'aggregate',
            release,
            aggregateId,
          });
          const key = {
            aggregateName,
            aggregateId,
            aggregateVersion,
            systemId: 'harness',
          };
          const sources = getAggregateSelectionSubscriptions(spec, key).map(
            binding => ({ source: store, binding }),
          );
          for (const binding of getServiceSelectionSubscriptions(spec, key)) {
            const source = yield* openService(binding);
            sources.push({ source, binding });
          }

          // Enroll only after every initial read succeeds. The harness's
          // FIFO will apply these inputs before any subsequent deltas.
          const initial = yield* Effect.forEach(
            sources,
            ({ source, binding }) =>
              readEnrolledSelection({
                db: source.db,
                release: source.release,
                selection: binding,
              }).pipe(Effect.map(upserted => ({ source, binding, upserted }))),
          );
          for (const { source, binding, upserted } of initial) {
            const subscription = { binding, acknowledgedIndex: null };
            source.subscriptions.push(subscription);
            queue.push({
              kind: 'selection',
              store: source,
              subscription,
              sourceIndex: 0,
              changes: { upserted, deleted: [] },
            });
          }
          stores.set(id, store);
          return store;
        }),
      );
    };

    const forService = (address: Parameters<typeof openService>[0]) =>
      acquisition.withPermits(1)(openService(address));

    const forCommand = (command: ISystemHarnessCommand) =>
      'aggregateName' in command ? forAggregate(command) : forService(command);

    return {
      forAggregate,
      forService,
      forCommand,
      list: () => Array.from(stores.values()),
    };
  },
);
