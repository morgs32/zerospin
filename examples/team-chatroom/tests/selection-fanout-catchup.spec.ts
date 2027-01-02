import { describe, expect, it } from '@effect/vitest';
import { makeContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { IDb } from '@zerospin/core/drizzle/types';
import { resolveModels } from '@zerospin/core/models/selectionModels';
import type { IAnyModels } from '@zerospin/core/models/types';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import { makeSystemSpec } from '@zerospin/sdk/server';
import { makeSelectionFanoutQueue } from '@zerospin/system-worker/makeSelectionFanoutQueue/makeSelectionFanoutQueue';
import { eq } from 'drizzle-orm';
import { Clock, Deferred, Effect, Exit, Fiber, Layer } from 'effect';
import { identity } from 'effect/Function';
import * as TestClock from 'effect/testing/TestClock';
import { afterAll, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Exercise source recovery against Team Chatroom storage. */
import { aggregateVersionRepoDbConfig } from '../../../packages/system-worker/src/AggregateVersionRepo/aggregateVersionRepoDbConfig.ts';
import { materializeCommandTx } from '../../../packages/system-worker/src/AggregateVersionRepo/materializeCommandTx.ts';
import { selectionDbConfig } from '../../../packages/system-worker/src/makeSelectionFanoutQueue/selectionStorage.ts';
import { ServiceVersionChains } from '../../../packages/system-worker/src/repoServices/ServiceVersionChains.ts';
import { serviceChainDbConfig } from '../../../packages/system-worker/src/ServiceChain/serviceChainDbConfig.ts';
import { serviceVersionRepoDbConfig } from '../../../packages/system-worker/src/ServiceVersionRepo/serviceVersionRepoDbConfig.ts';
import { teamInvitationV1 } from '../src/zerospin/models/teamInvitationV1.ts';
import { system } from '../src/zerospin/system.ts';
import { teamV2 } from '../src/zerospin/teamV2.ts';
import { usersV1 } from '../src/zerospin/usersV1.ts';

import { admittedAssignments } from './selection/admittedAssignments.ts';
/* oxlint-enable eslint/no-restricted-imports */
import { enrollFixtureSelection } from './selection/enrollFixtureSelection.ts';
import { evaluateAggregateSelectionBatch } from './selection/evaluateAggregateSelection.ts';
import { inviteeSession } from './selection/inviteeSession.ts';
import { openInvitationTeam } from './selection/openInvitationTeam.ts';
import { openSelectionAlarms } from './selection/openSelectionAlarms.ts';
import { openSelectionStorage } from './selection/openSelectionStorage.ts';
import { selectionExecution } from './selection/selectionExecution.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

const { managedRuntime } = makeConfig({ system });
afterAll(() => managedRuntime.dispose());

const users = {
  systemId: 'chatroom',
  aggregateName: 'team',
  aggregateVersion: 2,
  aggregateId: 'acme',
  serviceName: 'users',
  serviceVersion: 1,
  actorName: 'invitationPublisher',
  actorVersion: 1,
  namespace: 'invitationPublisher',
};
const models: IAnyModels = teamV2.models;
const teamDb = makeResourceDbConfig({
  models,
  otherTables: selectionDbConfig.tables,
});
const openTeam = openHarnessDb(teamDb);

const { subscriptions, selections, pendingChanges } = selectionDbConfig.schema;

function advance(
  db: IDb,
  previousSourceIndex: number,
  sourceIndex: number,
  serviceName = 'users',
) {
  return Effect.gen(function* () {
    const { selectionId } = db
      .update(selections)
      .set({ tip: sourceIndex })
      .where(eq(selections.serviceName, serviceName))
      .returning()
      .get()!;
    db.insert(pendingChanges)
      .values(
        yield* selectionDbConfig.tables.pendingChanges.encodeRow({
          selectionId,
          sourceIndex,
          previousSourceIndex,
          changes: {
            upserted: [],
            deleted: [{ modelName: 'teamInvitation', id: 'inv_old' }],
          },
        }),
      )
      .run();
  });
}

describe('Bounded selection catch-up', () => {
  // 1. Reject an unknown binding before delivery.
  // 2. Hold the initial reply while two callers and the alarm join.
  // 3. Cancel one caller and apply the baseline at zero for the other.
  it.effect(
    'waits at zero, isolates cancellation and shares the active delivery with the alarm',
    () =>
      Effect.gen(function* () {
        const db = yield* openTeam;
        const { alarms, recoveryRegistry } = yield* openSelectionAlarms;
        const entered = yield* Deferred.make<void>();
        const applied = yield* Deferred.make<void>();
        let attempts = 0;
        const queue = makeSelectionFanoutQueue({
          db,
          recoveryRegistry,
          admitAggregateSelection: ({ binding, inputs }) =>
            Effect.gen(function* () {
              attempts++;
              yield* Deferred.succeed(entered, undefined);
              yield* Deferred.await(applied);
              return admittedAssignments({ binding, inputs });
            }),
        });
        yield* alarms.commitWithRecovery(
          enrollFixtureSelection(db, users, teamV2),
        );

        // 1 — The enrolled subscription must remain idle.
        const refused = yield* Effect.exit(
          queue.catchup({ ...users, namespace: 'unregistered' }),
        );
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code: 'selection-binding-mismatch' },
        });
        expect(attempts).toBe(0);

        // 2 — A null acknowledgement leaves both callers waiting at zero.
        const cancelled = yield* Effect.forkChild(queue.catchup(users));
        yield* Deferred.await(entered);
        const waiting = yield* queue
          .catchup(users)
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* alarms.run();

        // 3 — The Repo keeps the single in-flight delivery alive.
        yield* Fiber.interrupt(cancelled);
        expect(Exit.hasInterrupts(yield* Fiber.await(cancelled))).toBe(true);
        expect(waiting.pollUnsafe()).toBeUndefined();
        yield* Deferred.succeed(applied, undefined);
        expect(yield* Fiber.join(waiting)).toBe(0);
        expect(yield* queue.catchup(users)).toBe(0);
        expect(attempts).toBe(1);
        expect(queue.due()).toEqual([]);
      }),
  );

  // 1. Stall Search and three other subscribers to fill all slots.
  // 2. Release Search at 41 and let Users and Feed take their turns.
  // 3. Finish Search at 42 and release the remaining subscribers.
  it.effect(
    'refills a freed slot fairly while Search has a backlog and other calls remain stalled',
    () =>
      Effect.gen(function* () {
        const db = yield* openTeam;
        const { alarms, recoveryRegistry } = yield* openSelectionAlarms;
        const search = { ...users, serviceName: 'search' };
        const stalled = ['archive', 'alerts', 'audit'].map(serviceName => ({
          ...users,
          serviceName,
        }));
        const feed = { ...users, serviceName: 'feed' };
        yield* alarms.commitWithRecovery(
          enrollFixtureSelection(db, search, teamV2),
        );
        db.update(subscriptions)
          .set({ acknowledgedIndex: 25 })
          .where(eq(subscriptions.serviceName, 'search'))
          .run();
        for (let index = 26; index <= 42; index++) {
          yield* advance(db, index - 1, index, search.serviceName);
        }
        for (const binding of [...stalled, users, feed]) {
          yield* alarms.commitWithRecovery(
            enrollFixtureSelection(db, binding, teamV2),
          );
        }

        const full = yield* Deferred.make<void>();
        const apply41 = yield* Deferred.make<void>();
        const applyRest = yield* Deferred.make<void>();
        const search42 = yield* Deferred.make<void>();
        const observed: [serviceName: string, through: number][] = [];
        const searchBatches: number[][] = [];
        const queue = makeSelectionFanoutQueue({
          db,
          recoveryRegistry,
          admitAggregateSelection: ({ binding, inputs }) =>
            Effect.gen(function* () {
              const { serviceName } = binding;
              const through = inputs.at(-1)!.sourceIndex;
              observed.push([serviceName, through]);
              if (serviceName === 'search') {
                searchBatches.push(inputs.map(input => input.sourceIndex));
              }
              if (observed.length === 4) {
                yield* Deferred.succeed(full, undefined);
              }
              if (serviceName === 'search' && through === 42) {
                yield* Deferred.succeed(search42, undefined);
              }
              if (serviceName !== 'users' && serviceName !== 'feed') {
                yield* Deferred.await(through === 41 ? apply41 : applyRest);
              }
              return admittedAssignments({ binding, inputs });
            }),
        });

        // 1 — Neither a new wait nor the alarm can open a fifth slot.
        const waiting = yield* Effect.forkChild(queue.catchup(search));
        yield* Deferred.await(full);
        const healthy = yield* Effect.forkChild(queue.catchup(users));
        yield* alarms.run();
        expect(observed).toHaveLength(4);
        expect(observed).toEqual(
          expect.arrayContaining([
            ['search', 41],
            ['archive', 42],
            ['alerts', 42],
            ['audit', 42],
          ]),
        );

        // 2 — Both healthy subscribers must advance before Search gets another turn.
        yield* Deferred.succeed(apply41, undefined);
        yield* Deferred.await(search42);
        expect(yield* Fiber.join(healthy)).toBe(42);
        expect(yield* queue.catchup(feed)).toBe(42);
        expect(observed.slice(4, 6)).toEqual(
          expect.arrayContaining([
            ['users', 42],
            ['feed', 42],
          ]),
        );
        expect(observed.slice(6)).toEqual([['search', 42]]);
        expect(searchBatches).toEqual([
          [26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41],
          [42],
        ]);
        expect(waiting.pollUnsafe()).toBeUndefined();

        // 3 — The remaining waits can now reach 42.
        yield* Deferred.succeed(applyRest, undefined);
        expect(yield* Fiber.join(waiting)).toBe(42);
        for (const binding of stalled) {
          expect(yield* queue.catchup(binding)).toBe(42);
        }
        expect(queue.due()).toEqual([]);
      }),
  );

  it.effect(
    'stops at a missing predecessor while a later subscriber advances',
    () =>
      Effect.gen(function* () {
        const db = yield* openTeam;
        const search = { ...users, serviceName: 'search' };
        const positions: number[] = [];
        const queue = makeSelectionFanoutQueue({
          db,
          recoveryRegistry: (yield* openSelectionAlarms).recoveryRegistry,
          admitAggregateSelection: ({ binding, inputs }) => {
            if (binding.serviceName === 'users') {
              positions.push(...inputs.map(input => input.sourceIndex));
            }
            return Effect.succeed(admittedAssignments({ binding, inputs }));
          },
        });
        yield* enrollFixtureSelection(db, users, teamV2);
        yield* advance(db, 0, 1);
        yield* advance(db, 2, 3);
        yield* enrollFixtureSelection(db, search, teamV2);
        yield* advance(db, 3, 4, search.serviceName);

        const failed = yield* Effect.exit(queue.catchup(users));
        expect(Exit.findErrorOption(failed)).toMatchObject({
          value: { code: 'selection-predecessor-mismatch' },
        });
        expect(yield* queue.catchup(search)).toBe(4);
        expect(positions).toEqual([0, 1]);
        expect(
          db
            .select()
            .from(pendingChanges)
            .orderBy(pendingChanges.sourceIndex)
            .all(),
        ).toMatchObject([{ sourceIndex: 3 }]);
      }),
  );

  it.effect(
    'reopens at the first unacknowledged change after partial and lost replies',
    () =>
      Effect.gen(function* () {
        const store = yield* openSelectionStorage(teamDb);
        yield* enrollFixtureSelection(store.db, users, teamV2);
        yield* advance(store.db, 0, 1);
        yield* advance(store.db, 1, 3);
        yield* advance(store.db, 3, 4);
        const offers: number[][] = [];
        for (const reply of ['prefix', 'lost', 'complete']) {
          const { db } = store;
          const queue = makeSelectionFanoutQueue({
            db,
            recoveryRegistry: (yield* openSelectionAlarms).recoveryRegistry,
            admitAggregateSelection: ({ binding, inputs }) => {
              offers.push(inputs.map(input => input.sourceIndex));
              if (reply === 'lost') return Effect.fail('lost reply');
              const applied = admittedAssignments({ binding, inputs });
              return Effect.succeed(
                reply === 'prefix' ? applied.slice(0, 1) : applied,
              );
            },
          });
          const [id] = queue.due();
          if (reply === 'prefix') {
            expect(yield* queue.deliver(id!)).toBe(0);
            expect(yield* queue.deliver(id!)).toBe(1);
          } else if (reply === 'lost') {
            const lost = yield* Effect.exit(queue.deliver(id!));
            expect(Exit.findErrorOption(lost)).toMatchObject({
              value: 'lost reply',
            });
          } else {
            expect(yield* queue.catchup(users)).toBe(4);
            expect(db.select().from(pendingChanges).all()).toEqual([]);
            break;
          }
          expect(db.select().from(subscriptions).get()?.acknowledgedIndex).toBe(
            1,
          );
          expect(
            db
              .select()
              .from(pendingChanges)
              .orderBy(pendingChanges.sourceIndex)
              .all(),
          ).toMatchObject([{ sourceIndex: 3 }, { sourceIndex: 4 }]);
          yield* store.reopen;
        }
        expect(offers).toEqual([[0], [1, 3, 4], [3, 4], [3, 4]]);
      }),
  );

  // 1. Fill all four delivery slots with stalled destinations.
  // 2. Request Users catch-up and run the alarm while the destinations are waiting.
  // 3. Let the four deliveries time out so Users can advance.
  it.effect(
    'releases saturated slots when four destination Chains never reply',
    () =>
      Effect.gen(function* () {
        const db = yield* openTeam;
        const { alarms, recoveryRegistry, wakeAt } = yield* openSelectionAlarms;
        const unresponsive = ['search', 'directory', 'alerts', 'audit'].map(
          serviceName => ({ ...users, serviceName }),
        );
        for (const binding of [...unresponsive, users]) {
          yield* alarms.commitWithRecovery(
            enrollFixtureSelection(db, binding, teamV2),
          );
        }
        const full = yield* Deferred.make<void>();
        const observed: string[] = [];
        let active = 0;
        const queue = makeSelectionFanoutQueue({
          db,
          recoveryRegistry,
          admitAggregateSelection: ({ binding, inputs }) =>
            Effect.gen(function* () {
              observed.push(binding.serviceName);
              if (binding.serviceName !== users.serviceName) {
                active++;
                if (active === 4) yield* Deferred.succeed(full, undefined);
                return yield* Effect.never.pipe(
                  Effect.ensuring(
                    Effect.sync(() => {
                      active--;
                    }),
                  ),
                );
              }
              return admittedAssignments({ binding, inputs });
            }),
        });

        // 1 — Wait until all four deliveries are in flight.
        const [first] = unresponsive;
        const stalled = yield* Effect.forkChild(
          Effect.exit(queue.catchup(first!)),
        );
        yield* Deferred.await(full);

        // 2 — Users and the alarm share the same saturated queue.
        const healthy = yield* Effect.forkChild(queue.catchup(users));
        yield* alarms.run();

        // 3 — Timing out releases the slots and leaves each stalled delivery due for retry.
        yield* TestClock.adjust('30 seconds');
        expect(observed).toEqual([
          'search',
          'directory',
          'alerts',
          'audit',
          'users',
        ]);
        expect(active).toBe(0);
        expect(yield* Fiber.join(healthy)).toBe(0);
        expect(Exit.findErrorOption(yield* Fiber.join(stalled))).toMatchObject({
          value: { code: 'selection-admission-timeout' },
        });
        expect(queue.due()).toHaveLength(4);
        expect(wakeAt()).not.toBeNull();
      }),
  );

  // 1. Search lacks a valid acknowledgement while Users confirms admission.
  // 2. Dispatch the alarm and request catch-up just before cooldown ends.
  // 3. Let the alarm retry Search without a caller.
  it.effect.each([
    { reason: 'a malformed reply', code: 'selection-acknowledgement-invalid' },
    { reason: 'an outage', code: 'search-offline' },
  ])(
    'retains the Search baseline after $reason until the alarm confirms admission',
    ({ reason, code }) =>
      Effect.gen(function* () {
        const db = yield* openTeam;
        const { alarms, recoveryRegistry, wakeAt, settled } =
          yield* openSelectionAlarms;
        const clock = yield* Clock.Clock;
        const now = vi
          .spyOn(Date, 'now')
          .mockImplementation(() => clock.currentTimeMillisUnsafe());
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            now.mockRestore();
          }),
        );
        const search = { ...users, serviceName: 'search' };
        for (const binding of [search, users]) {
          yield* alarms.commitWithRecovery(
            enrollFixtureSelection(db, binding, teamV2),
          );
        }
        let attempts = 0;
        const queue = makeSelectionFanoutQueue({
          db,
          recoveryRegistry,
          admitAggregateSelection: ({ binding, inputs }) => {
            const assignment = {
              binding,
              id: 'cmd_initial',
              destinationIndex: 1,
              sourceIndex: inputs[0]!.sourceIndex,
            };
            if (binding.serviceName === 'search' && ++attempts === 1) {
              return reason === 'an outage'
                ? Effect.fail({ code: 'search-offline' })
                : Effect.succeed([
                    { ...assignment, outcome: 'application-pending' },
                  ]);
            }
            return Effect.succeed([assignment]);
          },
        });

        // 1 — Search is the only subscriber that should remain due.
        const [searchId] = queue.due();
        const failure = yield* Effect.exit(queue.catchup(search));
        expect(Exit.findErrorOption(failure)).toMatchObject({
          value: { code },
        });
        expect(yield* queue.catchup(users)).toBe(0);
        const { pendingBaselines } = selectionDbConfig.schema;
        expect(db.select().from(pendingBaselines).all()).toMatchObject([
          { subscriberId: searchId },
        ]);

        // 2 — The alarm stays armed while the caller sees the cached failure.
        yield* TestClock.adjust('999 millis');
        yield* alarms.run();
        yield* settled;
        expect(queue.due()).toEqual([searchId]);
        expect(wakeAt()).not.toBeNull();
        expect(attempts).toBe(1);
        const cooling = yield* Effect.exit(queue.catchup(search));
        expect(Exit.findErrorOption(cooling)).toMatchObject({
          value: { code },
        });

        // 3 — Retry at the deadline and retire the idle alarm.
        yield* TestClock.adjust(1);
        yield* alarms.run();
        yield* settled;
        expect(attempts).toBe(2);
        expect(queue.due()).toEqual([]);
        expect(db.select().from(pendingBaselines).all()).toEqual([]);
        yield* alarms.run();
        expect(wakeAt()).toBeNull();
      }),
  );

  // 1. Let Users apply Red's baseline, then hold its reply at the RPC boundary.
  // 2. Commit both Teams' actions and attach a second wait on Red.
  // 3. Hold Red's delta reply until Blue has caught up on the same ServiceChain.
  it.effect(
    'releases Red at 42 and lets Blue reach its tip while Red awaits the reply for 43',
    () =>
      Effect.gen(function* () {
        const db = yield* openHarnessDb(serviceChainDbConfig);
        const key = { systemId: system.name, serviceName: usersV1.name };
        const ownedModels: IAnyModels = usersV1.models;
        const repo = yield* openHarnessDb(
          makeResourceDbConfig({
            models: ownedModels,
            subscriptions: usersV1.subscriptions,
            otherTables: serviceVersionRepoDbConfig.tables,
          }),
        );
        const { executeCommandOutbox, applied } = selectionExecution({
          db,
          repo,
          key,
          serviceRelease: usersV1,
          managedRuntime,
        });
        const chain = {
          db,
          key,
          registered: makeSystemSpec({ system }),
          executeCommandOutbox,
          commitWithRecovery: identity,
        };
        const baselineApplied = yield* Deferred.make<void>();
        const replyBaseline = yield* Deferred.make<void>();
        const deltaApplied = yield* Deferred.make<void>();
        const replyDelta = yield* Deferred.make<void>();
        const openSource = Effect.fn(function* (props: {
          aggregateId: string;
          tip: number;
        }) {
          const { aggregateId, tip } = props;
          const address = {
            aggregateId,
            aggregateName: teamV2.name,
            aggregateVersion: teamV2.version,
          };
          const source = { ...address, systemId: system.name };
          const binding = { ...users, ...source };
          const { db } = yield* openInvitationTeam(['bob']);
          db.insert(aggregateVersionRepoDbConfig.schema.materializationHead)
            .values({
              singletonId: 1,
              aggregateIndex: tip,
              dispositionChainHash: 'f'.repeat(64),
            })
            .run();
          db.insert(selections)
            .values({
              selectionId: 1,
              actorName: binding.actorName,
              actorVersion: binding.actorVersion,
              aggregateName: binding.aggregateName,
              aggregateId,
              serviceName: binding.serviceName,
              tip,
            })
            .run();
          const { alarms, recoveryRegistry } = yield* openSelectionAlarms;
          const queue = makeSelectionFanoutQueue({
            db,
            recoveryRegistry,
            admitAggregateSelection: delivery =>
              evaluateAggregateSelectionBatch({
                ...chain,
                delivery: { source, ...delivery },
              }).pipe(
                Effect.provideService(ServiceVersionChains, {
                  getRepo: () => Effect.die('Unexpected compacted history'),
                }),
                Effect.tap(() => {
                  if (aggregateId !== 'red') return Effect.void;
                  const [applied, reply] =
                    delivery.inputs[0]!._tag === 'Initial'
                      ? [baselineApplied, replyBaseline]
                      : [deltaApplied, replyDelta];
                  return Effect.andThen(
                    Deferred.succeed(applied, undefined),
                    Deferred.await(reply),
                  );
                }),
              ),
          });
          yield* alarms.commitWithRecovery(
            enrollFixtureSelection(db, binding, teamV2),
          );
          return { db, address, source, binding, queue, tip };
        });

        // 1 — Red's first wait captures a bound before the next write.
        const red = yield* openSource({ aggregateId: 'red', tip: 42 });
        const blue = yield* openSource({ aggregateId: 'blue', tip: 7 });
        const first = yield* Effect.forkChild(red.queue.catchup(red.binding));
        yield* Deferred.await(baselineApplied);

        // 2 — The later wait shares the outstanding baseline delivery.
        for (const { db, address, source, tip } of [red, blue]) {
          const result = yield* materializeCommandTx(db, {
            key: source,
            aggregateRelease: teamV2,
            mode: 'original',
            commitWithRecovery: identity,
            row: {
              ...address,
              ...inviteeSession(address.aggregateId, 'bob'),
              id: `cmd_${address.aggregateId}`,
              aggregateIndex: tip + 1,
              commandName:
                address.aggregateId === 'red'
                  ? 'declineInvitation'
                  : 'acceptInvitation',
              contractVersion: 1,
              payload: JSON.stringify({
                invitationId: 'inv_bob',
                userId: 'bob',
              }),
              outcome: null,
            },
          });
          expect(result?.outcome._tag).toBe('Success');
        }
        const later = yield* red.queue
          .catchup(red.binding)
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.succeed(replyBaseline, undefined);
        expect(yield* Fiber.join(first)).toBe(42);
        yield* Deferred.await(deltaApplied);

        // 3 — Users already applied Red at 43. Its source still retains that delta.
        expect(yield* blue.queue.catchup(blue.binding)).toBe(8);
        expect(blue.queue.due()).toEqual([]);
        expect(later.pollUnsafe()).toBeUndefined();
        expect(
          red.db.select().from(subscriptions).get()?.acknowledgedIndex,
        ).toBe(42);
        expect(red.db.select().from(pendingChanges).all()).toMatchObject([
          { sourceIndex: 43, previousSourceIndex: 42 },
        ]);
        expect(applied).toMatchObject([
          { serviceIndex: 1, sourceIndex: 42 },
          { serviceIndex: 2, sourceIndex: 43 },
          { serviceIndex: 3, sourceIndex: 7 },
          { serviceIndex: 4, sourceIndex: 8 },
        ]);
        const offers = yield* makeContractReadDb({
          db: repo,
          ...resolveModels(usersV1),
        }).findMany(teamInvitationV1, {
          orderBy: { status: 'asc' },
        });
        expect(offers).toMatchObject([
          {
            aggregateId: 'blue',
            resource: {
              id: 'inv_bob',
              status: 'accepted',
              respondedByUserId: 'bob',
            },
          },
          {
            aggregateId: 'red',
            resource: {
              id: 'inv_bob',
              status: 'declined',
              respondedByUserId: 'bob',
            },
          },
        ]);
        yield* Deferred.succeed(replyDelta, undefined);
        expect(yield* Fiber.join(later)).toBe(43);
        expect(red.queue.due()).toEqual([]);
        expect(red.db.select().from(pendingChanges).all()).toEqual([]);
      }).pipe(
        Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
      ),
  );
});
