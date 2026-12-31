import { makeZerospinError } from '@zerospin/error';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import * as Scope from 'effect/Scope';

import type { IAgentRelease } from '../../agent/AgentReleaseSchema.ts';
import { agentScheduleDbConfig } from '../../agent/agentScheduleDbConfig.ts';
import { AgentDeadlineError } from '../../agent/compileCommandSchedules.ts';
import { makeAgentViewMaterialization } from '../../agent/materializeAgentView.ts';
import { readAgentResources } from '../../agent/readAgentResources.ts';
import { makeTx } from '../../drizzle/make/makeTx.ts';
import type { IDb } from '../../drizzle/types.ts';
import { makeSelectedResourceDelta } from '../../models/reads/makeSelectedResourceDelta.ts';
import type { IEncodedResourceShape } from '../../models/types.ts';
import type { ISystem } from '../../system/types.ts';

import type {
  IHarnessOwnerStore,
  IHarnessStore,
  IQueuedHarnessWork,
} from './executionTypes.ts';
import { openHarnessDb } from './openHarnessDb.ts';

type IHarnessAgent = {
  db: IDb<typeof agentScheduleDbConfig>;
  resources: readonly IEncodedResourceShape[];
  status: 'ready' | 'initializationFailed' | 'inputStopped';
  view: ReturnType<typeof makeAgentViewMaterialization>;
};

// Only an authored deadline failure stops input. A failed transaction or
// interrupted read must leave the current confirmation pending for retry.
function scheduleCommitted<ERROR>(transaction: Effect.Effect<void, ERROR>) {
  return transaction.pipe(
    Effect.as(true),
    Effect.catchCause(cause =>
      AgentDeadlineError.fromCause(cause)
        ? Effect.succeed(false)
        : Effect.failCause(cause),
    ),
  );
}

/** The harness uses the same projected rows and deadline calculation as the durable host. */
export const makeHarnessAgents = Effect.fn('makeHarnessAgents')(function* (
  system: ISystem,
) {
  const scope = yield* Effect.scope;
  const instances = new Map<string, IHarnessAgent>();
  function definitions(store: IHarnessStore) {
    const { name, version } = store.release;
    return store.kind === 'aggregate'
      ? Object.values(system.aggregates[name]?.agents ?? {}).filter(
          agent => agent.aggregateVersion === version,
        )
      : Object.values(system.services[name]?.agents ?? {}).filter(
          agent => agent.serviceVersion === version,
        );
  }
  const instance = Effect.fn(function* (props: {
    store: IHarnessStore;
    agent: IAgentRelease;
  }) {
    const { store, agent } = props;
    const key = JSON.stringify([
      store.kind,
      store.release.name,
      store.kind === 'aggregate' ? store.aggregateId : null,
      agent.agentName,
      agent.agentVersion,
    ]);
    const existing = instances.get(key);
    if (existing !== undefined) return existing;
    const db = yield* openHarnessDb(agentScheduleDbConfig).pipe(
      Effect.provideService(Scope.Scope, scope),
    );
    const resources = yield* readAgentResources({ db: store.db, agent });
    const view = makeAgentViewMaterialization(agent);
    const installed = yield* scheduleCommitted(
      makeTx('HarnessAgent.install')(function* (tx) {
        yield* Effect.sync(() => view.install(tx, resources, null));
      })(db),
    );
    const current: IHarnessAgent = {
      db,
      resources,
      view,
      status: installed ? 'ready' : 'initializationFailed',
    };
    instances.set(key, current);
    return current;
  });
  // An owner may commit once while only some of its Agents have confirmed that command.
  const confirmations = new Map<IHarnessStore, Set<IAgentRelease>>();
  const catchUp = Effect.fn('HarnessAgent.catchUp')(
    function* (store: IHarnessStore) {
      const confirmation = confirmations.get(store);
      if (!confirmation) return;
      for (const agent of confirmation) {
        const current = yield* instance({ store, agent });
        if (current.status === 'ready') {
          const next = yield* readAgentResources({ db: store.db, agent });
          const delta = makeSelectedResourceDelta({
            before: current.resources,
            after: next,
          });
          const applied = yield* scheduleCommitted(
            makeTx('HarnessAgent.applySelectedDelta')(function* (tx) {
              yield* Effect.sync(() =>
                current.view.applyDelta(tx, delta, null),
              );
            })(current.db),
          );
          if (applied) current.resources = next;
          else current.status = 'inputStopped';
        }
        confirmation.delete(agent);
      }
      confirmations.delete(store);
    },
    Effect.mapError(() => makeZerospinError('system-harness-agent-failed')),
    Effect.uninterruptible,
  );

  const enqueueScheduledCommands = Effect.fn(
    'HarnessAgent.enqueueScheduledCommands',
  )(function* (props: {
    store: IHarnessOwnerStore;
    queue: IQueuedHarnessWork[];
  }) {
    const { store, queue } = props;
    yield* catchUp(store);
    for (const agent of definitions(store)) {
      const current = yield* instance({ store, agent });
      // A live failure leaves earlier occurrences runnable. A failed import has no schedule.
      if (current.status === 'initializationFailed') continue;
      const now = yield* Clock.currentTimeMillis;
      for (const occurrence of current.view.dueCommands(current.db, now)) {
        yield* makeTx('HarnessAgent.consumeScheduledCommand')(function* (tx) {
          return yield* Effect.sync(() =>
            current.view.consumeScheduledCommand(tx, occurrence),
          );
        })(current.db).pipe(
          Effect.tap(scheduled =>
            Effect.sync(() => {
              if (!scheduled) return;
              const progress = store.agentProgress.get(agent.agentName) ?? {
                admitted: 0,
                enqueued: 0,
              };
              const input = {
                ...scheduled,
                origin: 'scheduled' as const,
                agentName: agent.agentName,
                agentVersion: agent.agentVersion,
                pushIndex: Math.max(progress.enqueued, progress.admitted) + 1,
              };
              store.agentProgress.set(agent.agentName, {
                ...progress,
                enqueued: input.pushIndex,
              });
              queue.push({
                kind: 'agent',
                command:
                  store.kind === 'aggregate'
                    ? {
                        ...input,
                        aggregateName: store.release.name,
                        aggregateVersion: store.release.version,
                        aggregateId: store.aggregateId,
                      }
                    : {
                        ...input,
                        serviceName: store.release.name,
                        serviceVersion: store.release.version,
                      },
              });
            }),
          ),
          // A committed occurrence must enter the queue even if this flush is interrupted.
          Effect.uninterruptible,
        );
      }
    }
  });
  return {
    initialize: (stores: readonly IHarnessStore[]) =>
      Effect.gen(function* () {
        for (const store of stores) {
          for (const agent of definitions(store)) {
            yield* instance({ store, agent });
          }
        }
      }),
    retainConfirmation: (store: IHarnessStore) => {
      confirmations.set(store, new Set<IAgentRelease>(definitions(store)));
    },
    catchUp,
    reconcile: (
      stores: readonly IHarnessOwnerStore[],
      queue: IQueuedHarnessWork[],
    ) =>
      Effect.gen(function* () {
        for (const store of stores) {
          yield* store.execution.withPermits(1)(
            enqueueScheduledCommands({ store, queue }),
          );
        }
      }),
  };
});
