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
import { registerCommandScheduleWake } from '../../src/projection/registerCommandScheduleWake.js';
import { changeServiceReservationV1 } from '../declarations/contracts/service/changeServiceReservationV1.js';

const catalog = vi.hoisted(() => ({ version: 1 }));
vi.mock('../../src/getSystemSpec/getSystemSpec.js', async () => {
  const Effect = await import('effect/Effect');
  return {
    getCurrentAcceptedSystemSpec: () =>
      Effect.succeed({
        services: {
          reservations: { scheduleDispatcher: catalog.version },
        },
      }),
  };
});

it.effect(
  'recovers a lost admission reply and orders replacement after an in-flight offer',
  () =>
    Effect.gen(function* () {
      const actorName = 'member';
      const contract = changeServiceReservationV1;
      const delivered: { sourceIndex: number; payload: string }[] = [];
      let now = 100;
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
          const wake = registerCommandScheduleWake({
            db: () => db,
            key: {
              serviceName: 'reservations',
              serviceVersion,
            },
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
            wake,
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
              ).pipe(timers.commitWithRecovery),
            evaluate: (sourceIndex: number) =>
              retireCommandSchedule(db, { key: 'digest', sourceIndex }),
            pending: () =>
              db
                .select()
                .from(commandScheduleDbConfig.schema.commandSchedules)
                .all(),
          };
        });

      catalog.version = 1;
      const predecessor = yield* actor(1);
      const successor = yield* actor(2);
      yield* predecessor.replay(1, 300, 31);
      yield* successor.replay(1, 200, 42);

      now = 200;
      yield* successor.fire();
      expect(successor.alarm()).toBeNull();
      expect(delivered).toEqual([]);

      catalog.version = 2;
      yield* successor.wake;
      expect(successor.alarm()).toBe(200);
      expect(Exit.isFailure(yield* Effect.exit(successor.fire()))).toBe(true);
      expect(delivered).toEqual([]);
      expect(successor.pending()).toMatchObject([{ sourceIndex: 1 }]);

      successorCaughtUp = true;
      now = 1_200;
      expect(Exit.isFailure(yield* Effect.exit(successor.fire()))).toBe(true);
      expect(delivered).toEqual([
        { sourceIndex: 1, payload: expect.any(String) },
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

      yield* successor.replay(2, 3_000, 43);
      successor.evaluate(1);
      expect(successor.pending()).toMatchObject([
        { sourceIndex: 2, dueAt: 3_000 },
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
        successor.replay(3, 4_000, 44),
        {
          startImmediately: true,
        },
      );
      // The attempted replacement cannot even arm its alarm while Chain
      // admission holds the permit used by projection commits.
      expect(successor.alarmWrites()).toBe(alarmWrites);
      expect(successor.pending()).toMatchObject([{ sourceIndex: 2 }]);
      expect(admittedSourceIndex).toBe(1);

      yield* Deferred.succeed(allowAdmission, undefined);
      yield* Fiber.join(offering);
      yield* Fiber.join(replacing);
      expect(admittedSourceIndex).toBe(2);
      expect(successor.pending()).toMatchObject([
        { sourceIndex: 3, dueAt: 4_000 },
      ]);
    }),
);
