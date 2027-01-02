import { expect, it } from '@effect/vitest';
import {
  makeCommandScheduleOperations,
  retireCommandSchedule,
} from '@zerospin/core/commandSchedule/applyCommandSchedules';
import { commandScheduleDbConfig } from '@zerospin/core/commandSchedule/commandScheduleTables';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import { vi } from 'vitest';

import { makeRepoAlarms } from '../../src/makeDORepo/makeRepoAlarms.js';
import { makeWakeRegistry } from '../../src/makeWakeRegistry/makeWakeRegistry.js';
import { registerScheduleAlarm } from '../../src/projection/registerScheduleAlarm.js';
import { changeServiceReservationV1 } from '../declarations/contracts/service/changeServiceReservationV1.js';

it.effect(
  'recovers scheduled work across handoff, lost admission replies and replacement',
  () =>
    Effect.gen(function* () {
      const actorName = 'member';
      const contract = changeServiceReservationV1;
      const delivered: { sourceIndex: number; payload: string }[] = [];
      let now = 100;
      let dispatcher = 1;
      let dispatchCheck: Effect.Effect<boolean> | undefined;
      let successorCaughtUp = false;
      let admittedSourceIndex: number | undefined;
      let pauseAdmission: Effect.Effect<void> | undefined;
      using _clock = vi.spyOn(Date, 'now').mockImplementation(() => now);

      const actor = (serviceVersion: number) =>
        Effect.gen(function* () {
          const db = yield* makeProvisionedInMemorySqljsDb({
            dbConfig: commandScheduleDbConfig,
          });
          let alarm: number | null = null;
          let alarmWrites = 0;
          const timers = makeRepoAlarms<never>(
            {
              getAlarm: async () => alarm,
              setAlarm: async time => {
                alarmWrites++;
                alarm = Number(time);
              },
              deleteAlarm: async () => {
                alarm = null;
              },
            },
            () => {},
          );
          const wake = registerScheduleAlarm({
            db: () => db,
            designated: Effect.suspend(
              () =>
                dispatchCheck ?? Effect.succeed(dispatcher === serviceVersion),
            ),
            hook: `actor:${actorName}`,
            wake: makeWakeRegistry(timers),
            caughtUp: Effect.sync(
              () => serviceVersion === 1 || successorCaughtUp,
            ),
            recover: ({ sourceIndex }) =>
              Effect.sync(() => admittedSourceIndex === sourceIndex),
            admit: offer =>
              Effect.gen(function* () {
                delivered.push({
                  sourceIndex: offer.schedule.sourceIndex,
                  payload: offer.payload,
                });
                if (pauseAdmission) {
                  yield* pauseAdmission;
                  admittedSourceIndex = offer.schedule.sourceIndex;
                  return;
                }
                admittedSourceIndex = offer.schedule.sourceIndex;
                return yield* Effect.fail('lost admission reply');
              }),
          });
          return {
            wake: wake.reconcile,
            alarm: () => alarm,
            alarmWrites: () => alarmWrites,
            fire: () =>
              Effect.sync(() => {
                alarm = null;
              }).pipe(Effect.andThen(timers.run())),
            replay: (sourceIndex: number, at: number, expiresAt: number) =>
              Effect.sync(() =>
                db.transaction(tx =>
                  Effect.runSync(
                    makeCommandScheduleOperations({
                      tx,
                      sourceIndex,
                      contracts: { changeServiceReservation: contract },
                    }).scheduleCommand(contract, {
                      key: 'digest',
                      at,
                      payload: {
                        reservationId: 'arv_one',
                        expiresAt,
                        action: 'update',
                      },
                    }),
                  ),
                ),
              ).pipe(wake.commitProjection),
            evaluate: (sourceIndex: number) =>
              retireCommandSchedule(db, { key: 'digest', sourceIndex }),
            pending: () =>
              db
                .select()
                .from(commandScheduleDbConfig.schema.commandSchedules)
                .all(),
          };
        });

      const predecessor = yield* actor(1);
      const successor = yield* actor(2);
      yield* predecessor.replay(1, 300, 31);
      yield* successor.replay(1, 200, 42);

      now = 200;
      yield* successor.fire();
      expect(successor.alarm()).toBeNull();
      expect(delivered).toEqual([]);

      dispatcher = 2;
      // A new projection commit can wake this key after activation passed it.
      yield* successor.replay(2, 200, 42);
      expect(successor.alarm()).toBe(200);
      expect(Exit.isFailure(yield* Effect.exit(successor.fire()))).toBe(true);
      expect(delivered).toEqual([]);
      expect(successor.pending()).toMatchObject([{ sourceIndex: 2 }]);

      successorCaughtUp = true;
      now = 1_200;
      expect(Exit.isFailure(yield* Effect.exit(successor.fire()))).toBe(true);
      expect(delivered).toEqual([
        { sourceIndex: 2, payload: expect.any(String) },
      ]);
      expect(JSON.parse(delivered[0]!.payload)).toMatchObject({
        expiresAt: 42,
      });

      yield* predecessor.fire();
      expect(predecessor.alarm()).toBeNull();
      now = 2_200;
      yield* successor.fire();
      expect(delivered).toHaveLength(1);
      expect(successor.pending()).toEqual([]);

      yield* successor.replay(3, 3_000, 43);
      successor.evaluate(2);
      expect(successor.pending()).toMatchObject([
        { sourceIndex: 3, dueAt: 3_000 },
      ]);
      yield* successor.fire();
      expect(successor.alarm()).toBe(3_000);

      const offerStarted = yield* Deferred.make<void>();
      const allowAdmission = yield* Deferred.make<void>();
      pauseAdmission = Deferred.succeed(offerStarted, undefined).pipe(
        Effect.andThen(Deferred.await(allowAdmission)),
      );
      now = 3_000;
      const offering = yield* Effect.forkChild(successor.fire());
      yield* Deferred.await(offerStarted);

      const alarmWrites = successor.alarmWrites();
      const replacing = yield* Effect.forkChild(
        successor.replay(4, 4_000, 44),
        {
          startImmediately: true,
        },
      );
      // The attempted replacement cannot even arm its alarm while Chain
      // admission holds the permit used by projection commits.
      expect(successor.alarmWrites()).toBe(alarmWrites);
      expect(successor.pending()).toMatchObject([{ sourceIndex: 3 }]);
      expect(admittedSourceIndex).toBe(2);

      yield* Deferred.succeed(allowAdmission, undefined);
      yield* Fiber.join(offering);
      yield* Fiber.join(replacing);
      expect(admittedSourceIndex).toBe(3);
      expect(successor.pending()).toMatchObject([
        { sourceIndex: 4, dueAt: 4_000 },
      ]);

      // A catalog lookup started before handoff can arrive after a newer wake on the
      // same physical key. Reconciliation must survive that stale reply.
      now = 4_000;
      const checking = yield* Deferred.make<void>();
      const oldSelection = yield* Deferred.make<boolean>();
      dispatchCheck = Deferred.succeed(checking, undefined).pipe(
        Effect.andThen(Deferred.await(oldSelection)),
      );
      const staleCheck = yield* Effect.forkChild(successor.fire());
      yield* Deferred.await(checking);
      yield* successor.wake;
      yield* Deferred.succeed(oldSelection, false);
      yield* Fiber.join(staleCheck);

      expect(successor.alarm()).toBe(4_000);
      expect(successor.pending()).toMatchObject([{ sourceIndex: 4 }]);
      expect(delivered).toHaveLength(2);
      dispatchCheck = undefined;
      yield* successor.fire();
      expect(admittedSourceIndex).toBe(4);
      expect(successor.pending()).toEqual([]);
    }),
);
