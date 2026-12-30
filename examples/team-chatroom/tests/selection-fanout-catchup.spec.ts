import { describe, expect, it } from '@effect/vitest';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { IDb } from '@zerospin/core/drizzle/types';
import type { ISelectionBinding } from '@zerospin/core/models/selectionBinding';
import type { ISelectionInput } from '@zerospin/core/models/selectionInput';
import type { IAnyModels } from '@zerospin/core/models/types';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import { makeSelectionFanoutQueue } from '@zerospin/system-worker/makeSelectionFanoutQueue/makeSelectionFanoutQueue';
import { eq } from 'drizzle-orm';
import { Clock, Deferred, Effect, Exit, Fiber } from 'effect';
import * as TestClock from 'effect/testing/TestClock';
import { vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Exercise source recovery against Team Chatroom storage. */
import {
  aggregateSelectionDbConfig,
  enrollAggregateSelectionTx,
} from '../../../packages/system-worker/src/makeSelectionFanoutQueue/selectionStorage.ts';
import { teamV2 } from '../src/zerospin/teamV2.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { openSelectionAlarms } from './selection/openSelectionAlarms.ts';
import { openSelectionStorage } from './selection/openSelectionStorage.ts';

const users = {
  systemId: 'chatroom',
  aggregateName: 'team',
  aggregateVersion: 2,
  aggregateId: 'acme',
  serviceName: 'users',
  serviceVersion: 1,
  actorName: 'invitationPublisher',
  actorVersion: 1,
  namespace: 'teamInvitations',
};
const models: IAnyModels = teamV2.models;
const teamDb = makeResourceDbConfig({
  models,
  otherTables: aggregateSelectionDbConfig.tables,
});
const openTeam = openHarnessDb(teamDb);

const { subscriptions, selections, pendingChanges } =
  aggregateSelectionDbConfig.schema;

function appliedAssignments(
  binding: ISelectionBinding,
  inputs: readonly ISelectionInput[],
) {
  return inputs.map(({ sourceIndex }) => ({
    binding,
    applied: true,
    id: `cmd_${sourceIndex}`,
    sourceIndex,
    destinationIndex: sourceIndex + 1,
  }));
}

function advance(db: IDb, previousSourceIndex: number, sourceIndex: number) {
  return Effect.gen(function* () {
    const { selectionId } = db
      .update(selections)
      .set({ tip: sourceIndex })
      .returning()
      .get()!;
    db.insert(pendingChanges)
      .values(
        yield* aggregateSelectionDbConfig.tables.pendingChanges.encodeRow({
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
              return appliedAssignments(binding, inputs);
            }),
        });
        yield* alarms.commitWithRecovery(
          enrollAggregateSelectionTx(db, users, teamV2),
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
          enrollAggregateSelectionTx(db, search, teamV2),
        );
        db.update(subscriptions)
          .set({ acknowledgedIndex: 25 })
          .where(eq(subscriptions.serviceName, 'search'))
          .run();
        for (let index = 26; index <= 42; index++) {
          yield* advance(db, index - 1, index);
        }
        for (const binding of [...stalled, users, feed]) {
          yield* alarms.commitWithRecovery(
            enrollAggregateSelectionTx(db, binding, teamV2),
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
              return appliedAssignments(binding, inputs);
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
            return Effect.succeed(appliedAssignments(binding, inputs));
          },
        });
        yield* enrollAggregateSelectionTx(db, users, teamV2);
        yield* advance(db, 0, 1);
        yield* advance(db, 2, 3);
        yield* enrollAggregateSelectionTx(db, search, teamV2);
        yield* advance(db, 3, 4);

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
        ).toMatchObject([{ sourceIndex: 3 }, { sourceIndex: 4 }]);
      }),
  );

  it.effect(
    'reopens at the first unacknowledged change after partial and lost replies',
    () =>
      Effect.gen(function* () {
        const store = yield* openSelectionStorage(teamDb);
        yield* enrollAggregateSelectionTx(store.db, users, teamV2);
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
              const applied = appliedAssignments(binding, inputs);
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

  // 1. Fill all four delivery slots with stalled Search subscriptions.
  // 2. Request Users catch-up and run the alarm while Search is waiting.
  // 3. Let Search time out so Users can advance.
  it.effect(
    'releases saturated slots when one Search Chain never replies to its subscriptions',
    () =>
      Effect.gen(function* () {
        const db = yield* openTeam;
        const { alarms, recoveryRegistry, wakeAt } = yield* openSelectionAlarms;
        const search = [1, 2, 3, 4].map(serviceVersion => ({
          ...users,
          serviceName: 'search',
          serviceVersion,
        }));
        for (const binding of [...search, users]) {
          yield* alarms.commitWithRecovery(
            enrollAggregateSelectionTx(db, binding, teamV2),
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
              if (binding.serviceName === 'search') {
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
              return appliedAssignments(binding, inputs);
            }),
        });

        // 1 — Wait until all four Search deliveries are in flight.
        const [first] = search;
        const stalled = yield* Effect.forkChild(
          Effect.exit(queue.catchup(first!)),
        );
        yield* Deferred.await(full);

        // 2 — Users and the alarm share the same saturated queue.
        const healthy = yield* Effect.forkChild(queue.catchup(users));
        yield* alarms.run();

        // 3 — Timing out releases the slots and leaves Search due for retry.
        yield* TestClock.adjust('30 seconds');
        expect(observed).toEqual([
          'search',
          'search',
          'search',
          'search',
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

  // 1. Search cannot confirm application while Users applies its baseline.
  // 2. Dispatch the alarm and request catch-up just before cooldown ends.
  // 3. Let the alarm retry Search without a caller.
  it.effect.each([
    { reason: 'admission alone', code: 'selection-acknowledgement-invalid' },
    { reason: 'an outage', code: 'search-offline' },
  ])(
    'retains the Search baseline after $reason until the alarm recovers its application',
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
            enrollAggregateSelectionTx(db, binding, teamV2),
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
                : Effect.succeed([assignment]);
            }
            return Effect.succeed([{ ...assignment, applied: true }]);
          },
        });

        // 1 — Search is the only subscriber that should remain due.
        const [searchId] = queue.due();
        const failure = yield* Effect.exit(queue.catchup(search));
        expect(Exit.findErrorOption(failure)).toMatchObject({
          value: { code },
        });
        expect(yield* queue.catchup(users)).toBe(0);
        const { pendingBaselines } = aggregateSelectionDbConfig.schema;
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

  // 1. Capture 42 and hold the initial reply.
  // 2. Advance the selection and attach a wait through 43.
  // 3. Hold Acme at 43 while its first wait and Beacon can both finish.
  it.effect(
    'releases Acme at 42 and lets Beacon reach its tip while Acme stalls at 43',
    () =>
      Effect.gen(function* () {
        const db = yield* openTeam;
        const { alarms, recoveryRegistry } = yield* openSelectionAlarms;
        const offered = yield* Deferred.make<void>();
        const reply = yield* Deferred.make<void>();
        const delta = yield* Deferred.make<void>();
        const applyDelta = yield* Deferred.make<void>();
        const queue = makeSelectionFanoutQueue({
          db,
          recoveryRegistry,
          admitAggregateSelection: ({ binding, inputs }) =>
            Effect.gen(function* () {
              expect(inputs).toHaveLength(1);
              const input = inputs[0]!;
              if (input._tag === 'Initial') {
                expect(input.sourceIndex).toBe(42);
                yield* Deferred.succeed(offered, undefined);
                yield* Deferred.await(reply);
                return appliedAssignments(binding, inputs);
              }
              expect(input).toMatchObject({
                previousSourceIndex: 42,
                sourceIndex: 43,
              });
              yield* Deferred.succeed(delta, undefined);
              yield* Deferred.await(applyDelta);
              return appliedAssignments(binding, inputs);
            }),
        });
        // 1 — The first wait captures its own bound before the next write.
        db.insert(selections)
          .values({
            selectionId: 1,
            actorName: users.actorName,
            actorVersion: users.actorVersion,
            aggregateId: users.aggregateId,
            tip: 42,
          })
          .run();
        yield* alarms.commitWithRecovery(
          enrollAggregateSelectionTx(db, users, teamV2),
        );
        const first = yield* Effect.forkChild(queue.catchup(users));
        yield* Deferred.await(offered);

        // 2 — Both waits now share the outstanding delivery.
        yield* advance(db, 42, 43);
        const later = yield* queue
          .catchup(users)
          .pipe(Effect.forkChild({ startImmediately: true }));

        // 3 — The baseline can release only the first wait.
        yield* Deferred.succeed(reply, undefined);
        expect(yield* Fiber.join(first)).toBe(42);
        yield* Deferred.await(delta);

        const beacon = { ...users, aggregateId: 'beacon' };
        const beaconDb = yield* openTeam;
        yield* enrollAggregateSelectionTx(beaconDb, beacon, teamV2);
        yield* advance(beaconDb, 0, 8);
        const beaconQueue = makeSelectionFanoutQueue({
          db: beaconDb,
          recoveryRegistry: (yield* openSelectionAlarms).recoveryRegistry,
          admitAggregateSelection: ({ binding, inputs }) =>
            Effect.succeed(appliedAssignments(binding, inputs)),
        });
        expect(yield* beaconQueue.catchup(beacon)).toBe(8);
        expect(beaconQueue.due()).toEqual([]);
        expect(later.pollUnsafe()).toBeUndefined();
        yield* Deferred.succeed(applyDelta, undefined);
        expect(yield* Fiber.join(later)).toBe(43);
        expect(queue.due()).toEqual([]);
      }),
  );
});
