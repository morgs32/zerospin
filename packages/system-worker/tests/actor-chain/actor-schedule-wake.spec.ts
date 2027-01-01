import { expect, it } from '@effect/vitest';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { vi } from 'vitest';

import { makeRepoAlarms } from '../../src/makeDORepo/makeRepoAlarms.js';
import { makeWakeRegistry } from '../../src/makeWakeRegistry/makeWakeRegistry.js';
import { actorScheduleDbConfig } from '../../src/projection/actorScheduleTables.js';
import {
  makeActorScheduleOperations,
  retireEvaluatedActorSchedule,
} from '../../src/projection/applyActorSchedules.js';
import { registerActorScheduleWake } from '../../src/projection/registerActorScheduleWake.js';
import { changeServiceReservationV1 } from '../declarations/contracts/service/changeServiceReservationV1.js';

const catalog = vi.hoisted(() => ({ version: 1 }));
vi.mock('../../src/getSystemSpec/getSystemSpec.js', async () => {
  const Effect = await import('effect/Effect');
  return {
    getCurrentAcceptedSystemSpec: () =>
      Effect.succeed({
        services: {
          reservations: { scheduleDispatchers: { member: catalog.version } },
        },
      }),
  };
});

it.effect(
  'rearms a dormant successor and retries its replayed offer through a newer pending occurrence',
  () =>
    Effect.gen(function* () {
      const actorName = 'member';
      const identity = { userId: 'bob' };
      const contract = changeServiceReservationV1;
      const delivered: { sourceIndex: number; payload: string }[] = [];
      let now = 100;
      let successorCaughtUp = false;
      using _clock = vi.spyOn(Date, 'now').mockImplementation(() => now);

      const actor = (serviceVersion: number) =>
        Effect.gen(function* () {
          const db = yield* makeProvisionedInMemorySqljsDb({
            dbConfig: actorScheduleDbConfig,
          });
          let alarm: number | null = null;
          const timers = makeRepoAlarms<never>(
            {
              getAlarm: async () => alarm,
              setAlarm: async time => {
                alarm = Number(time);
              },
              deleteAlarm: async () => {
                alarm = null;
              },
            },
            () => {},
          );
          const wake = registerActorScheduleWake({
            db: () => db,
            key: {
              actorName,
              actorVersion: serviceVersion,
              identity,
              serviceName: 'reservations',
              serviceVersion,
            },
            wake: makeWakeRegistry(timers),
            caughtUp: Effect.sync(
              () => serviceVersion === 1 || successorCaughtUp,
            ),
            admit: offer =>
              Effect.gen(function* () {
                delivered.push({
                  sourceIndex: offer.schedule.sourceIndex,
                  payload: offer.payload,
                });
                if (delivered.length === 1) {
                  return yield* Effect.fail('lost admission reply');
                }
              }),
          });
          return {
            wake,
            alarm: () => alarm,
            fire: () =>
              Effect.sync(() => {
                alarm = null;
              }).pipe(Effect.andThen(timers.run())),
            replay: (sourceIndex: number, at: number, expiresAt: number) =>
              Effect.sync(() =>
                db.transaction(tx =>
                  Effect.runSync(
                    makeActorScheduleOperations({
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
              db.transaction(tx =>
                retireEvaluatedActorSchedule({
                  tx,
                  schedule: { actorName, identity, key: 'digest', sourceIndex },
                  actorName,
                  identity,
                }),
              ),
            pending: () =>
              db
                .select()
                .from(actorScheduleDbConfig.schema.actorSchedules)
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
      expect(successor.pending()).toMatchObject([
        { sourceIndex: 1, offered: false },
      ]);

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
      yield* successor.replay(2, 3_000, 43);
      now = 2_200;
      yield* successor.fire();
      expect(delivered).toEqual([delivered[0], delivered[0]]);

      successor.evaluate(1);
      expect(successor.pending()).toMatchObject([
        { sourceIndex: 2, dueAt: 3_000, offered: false },
      ]);
      expect(successor.alarm()).toBe(3_000);
    }),
);
