import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Semaphore from 'effect/Semaphore';
import { isEqual } from 'es-toolkit';

import { makeResourceDbConfig } from '../../drizzle/make/makeDbConfig/makeDbConfig.ts';
import { readEnrolledSelection } from '../../models/reads/readActorSelection.ts';
import type { ISelectionBinding } from '../../models/selectionBinding.ts';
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
import type { ISystemHarness, ISystemHarnessCommand } from './types.ts';

/** Own one scoped resource database for each exact registered owner/release. */
export const makeHarnessStores = Effect.fn('makeHarnessStores')(
  function* (props: {
    system: ISystem;
    queue: IQueuedHarnessWork[];
    indexByChain: ReadonlyMap<string, number>;
  }) {
    const { system, queue, indexByChain } = props;
    const spec = makeSystemSpec({ system });
    const stores = new Map<string, IHarnessOwnerStore>();
    // Enrollment belongs to the publisher selection and destination Chain.
    // Remember it after end so another release cannot enqueue a second start.
    const enrolledServiceSelections = new Set<string>();
    const serviceSelectionKey = (binding: ISelectionBinding) =>
      JSON.stringify([
        binding.serviceName,
        binding.serviceVersion,
        binding.actorName,
        binding.actorVersion,
        binding.namespace,
        binding.aggregateName,
        binding.aggregateId,
      ]);
    const executionByChain = new Map<string, Semaphore.Semaphore>();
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
        const chainAddress = JSON.stringify(chain);
        const execution =
          executionByChain.get(chainAddress) ?? Semaphore.makeUnsafe(1);
        executionByChain.set(chainAddress, execution);
        const store: IHarnessOwnerStore = {
          ...owner,
          chainAddress,
          db,
          execution,
          publication: Semaphore.makeUnsafe(1),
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
          const releases = spec.aggregates[aggregateName]!.releases;
          const current = releases[aggregateVersion]!;
          const inherited = new Set(Object.keys(current.subscriptions ?? {}));
          for (let ancestor = current; inherited.size > 0; ) {
            for (const name of inherited) {
              if (
                !isEqual(
                  ancestor.subscriptions?.[name],
                  current.subscriptions?.[name],
                )
              ) {
                inherited.delete(name);
              }
            }
            for (const binding of getServiceSelectionSubscriptions(spec, {
              ...key,
              aggregateVersion: ancestor.version,
            })) {
              if (!inherited.delete(binding.namespace)) continue;
              const source = yield* openService(binding);
              if (
                !enrolledServiceSelections.has(serviceSelectionKey(binding))
              ) {
                sources.push({ source, binding });
              }
            }
            const previous = ancestor.branchFrom ?? ancestor.rebuildFrom;
            if (previous === undefined) break;
            ancestor = releases[previous]!;
          }

          // Publish each baseline and install its delta recipient under the same
          // permit that covers the publisher's materialization and queue writes.
          const enroll = Effect.gen(function* () {
            const initial = yield* Effect.forEach(
              sources,
              ({ source, binding }) =>
                readEnrolledSelection({
                  db: source.db,
                  release: source.release,
                  selection: binding,
                }).pipe(
                  Effect.map(upserted => ({
                    source,
                    binding,
                    upserted,
                    sourceIndex: indexByChain.get(source.chainAddress) ?? 0,
                  })),
                ),
            );
            for (const { source, binding, upserted, sourceIndex } of initial) {
              const subscription = { binding, acknowledgedIndex: null };
              if (source.kind === 'service') {
                enrolledServiceSelections.add(serviceSelectionKey(binding));
              }
              source.subscriptions.push(subscription);
              queue.push({
                kind: 'selection',
                store: source,
                subscription,
                sourceIndex,
                delivery: {
                  _tag: 'Changes',
                  changes: { upserted, deleted: [] },
                },
              });
            }
          });
          const publishers = new Set(sources.map(({ source }) => source));
          yield* Array.from(publishers).reduce(
            (effect, source) => source.publication.withPermits(1)(effect),
            enroll,
          );
          stores.set(id, store);
          return store;
        }),
      );
    };

    const forService = (address: Parameters<typeof openService>[0]) =>
      acquisition.withPermits(1)(openService(address));

    const forCommand = (command: ISystemHarnessCommand) =>
      'aggregateName' in command ? forAggregate(command) : forService(command);

    const queueSubscriptionEnd = (
      publisherKey: string,
      matches: (binding: ISelectionBinding) => boolean,
    ) =>
      acquisition.withPermits(1)(
        Effect.gen(function* () {
          const store = stores.get(publisherKey);
          if (!store)
            return yield* makeZerospinError('selection-binding-mismatch');
          yield* store.publication.withPermits(1)(
            Effect.gen(function* () {
              const covered = store.subscriptions.filter(entry =>
                matches(entry.binding),
              );
              const [subscription] = covered;
              if (!subscription)
                return yield* makeZerospinError('selection-binding-mismatch');

              // Freeze the stop behind queued publisher changes and remove every
              // enrollment for this selection and destination Chain together.
              for (const entry of covered) {
                store.subscriptions.splice(
                  store.subscriptions.indexOf(entry),
                  1,
                );
              }
              queue.push({
                kind: 'selection',
                store,
                subscription,
                sourceIndex: indexByChain.get(store.chainAddress) ?? 0,
                delivery: { _tag: 'End' },
              });
            }),
          );
        }),
      );

    const endAggregateSubscription = (
      input: Parameters<ISystemHarness<ISystem>['endAggregateSubscription']>[0],
    ) =>
      queueSubscriptionEnd(
        JSON.stringify([
          input.aggregateName,
          input.aggregateId,
          input.aggregateVersion,
        ]),
        binding =>
          binding.serviceName === input.serviceName &&
          binding.namespace === input.namespace,
      );
    const endServiceSubscription = (
      input: Parameters<ISystemHarness<ISystem>['endServiceSubscription']>[0],
    ) =>
      queueSubscriptionEnd(
        JSON.stringify([input.serviceName, input.serviceVersion]),
        binding =>
          binding.aggregateName === input.aggregateName &&
          binding.aggregateId === input.aggregateId &&
          binding.namespace === input.namespace,
      );

    return {
      forAggregate,
      forService,
      forCommand,
      endAggregateSubscription,
      endServiceSubscription,
      list: () => Array.from(stores.values()),
    };
  },
);
