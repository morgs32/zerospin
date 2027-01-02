import {
  readDueCommandSchedule,
  retireCommandSchedule,
} from '@zerospin/core/commandSchedule/applyCommandSchedules';
import { commandScheduleDbConfig } from '@zerospin/core/commandSchedule/commandScheduleTables';
import type { CommandScheduleSchema } from '@zerospin/core/contracts/CommandSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import { isZerospinError, makeZerospinError } from '@zerospin/error';
import { asc } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import type { IWakeRegistry } from '../makeWakeRegistry/makeWakeRegistry.js';

const { commandSchedules } = commandScheduleDbConfig.schema;

type IScheduledOffer = {
  origin: 'scheduled';
  hook: string;
  schedule: typeof CommandScheduleSchema.Type;
  commandName: string;
  contractVersion: number;
  payload: string;
};

/** Offer the current pending occurrence. The Chain commit makes it immutable. */
export function registerScheduleAlarm<R>(props: {
  db: () => IDb;
  designated: Effect.Effect<boolean, unknown, R>;
  hook: string;
  wake: IWakeRegistry<R>;
  caughtUp: Effect.Effect<boolean, unknown, R>;
  recover: (
    occurrence: typeof CommandScheduleSchema.Type,
  ) => Effect.Effect<boolean, unknown, R>;
  admit: (offer: IScheduledOffer) => Effect.Effect<unknown, unknown, R>;
}) {
  const { wake } = props;
  let dormant = false;
  let recoverPending = true;
  let wakeGeneration = 0;
  wake.register('commandSchedule', {
    readNextWakeAt() {
      if (dormant) return null;
      const next = props
        .db()
        .select({ dueAt: commandSchedules.dueAt })
        .from(commandSchedules)
        .orderBy(asc(commandSchedules.dueAt))
        .get();
      return next && recoverPending ? Date.now() : (next?.dueAt ?? null);
    },
    run: Effect.gen(function* () {
      const now = Date.now();
      if (dormant) return;
      const db = props.db();
      if (recoverPending) {
        if (
          !db.select({ key: commandSchedules.key }).from(commandSchedules).get()
        ) {
          return;
        }
      } else if (!readDueCommandSchedule(db, now)) {
        return;
      }
      const generation = wakeGeneration;
      const designated = yield* props.designated;
      if (generation !== wakeGeneration) return;
      if (!designated) {
        dormant = true;
        return;
      }
      if (recoverPending) {
        const pending = db
          .select({
            key: commandSchedules.key,
            sourceIndex: commandSchedules.sourceIndex,
          })
          .from(commandSchedules)
          .all();
        for (const occurrence of pending) {
          if (yield* props.recover(occurrence)) {
            retireCommandSchedule(db, occurrence);
          }
        }
        if (generation !== wakeGeneration) return;
        recoverPending = false;
      }
      const due = readDueCommandSchedule(db, now);
      if (!due) return;
      const occurrence = { key: due.key, sourceIndex: due.sourceIndex };
      // A lost reply can put the Chain ahead of its evaluator. Recover the
      // admitted occurrence before requiring a current projection to offer new work.
      if (yield* props.recover(occurrence)) {
        retireCommandSchedule(db, occurrence);
        return;
      }
      if (!(yield* props.caughtUp)) {
        return yield* makeZerospinError('command-schedule-replay-pending');
      }
      // Projection commits take this permit too. Keep the reread, admission
      // and acknowledgement ordered with replacements and cancellations.
      yield* Effect.gen(function* () {
        if (generation !== wakeGeneration) return;
        const row = readDueCommandSchedule(db, Date.now());
        if (!row) return;
        const { commandName, contractVersion, payload } =
          yield* commandScheduleDbConfig.tables.commandSchedules.decodeRow(row);
        const accepted = yield* props
          .admit({
            origin: 'scheduled',
            hook: props.hook,
            schedule: {
              key: row.key,
              sourceIndex: row.sourceIndex,
            },
            commandName,
            contractVersion,
            payload: JSON.stringify(payload),
          })
          .pipe(
            Effect.as(true),
            Effect.catch(error => {
              if (
                !isZerospinError(error) ||
                (error.code !== 'command-schedule-dispatcher-inactive' &&
                  error.code !== 'owner-release-retired')
              ) {
                return Effect.fail(error);
              }
              if (generation === wakeGeneration) dormant = true;
              return Effect.succeed(false);
            }),
          );
        if (accepted) retireCommandSchedule(db, row);
      }).pipe(wake.commitWithRecovery);
    }),
  });
  const projectionCommitted = Effect.sync(() => {
    wakeGeneration++;
    if (dormant) {
      dormant = false;
      recoverPending = true;
    }
  });

  return {
    reconcile: Effect.sync(() => {
      wakeGeneration++;
      dormant = false;
      recoverPending = true;
    }).pipe(Effect.andThen(() => wake.reconcile())),
    // A projection can commit after its physical key was passed by activation.
    // Reconsider the dispatcher independently of the activation page.
    projectionCommitted,
    commitProjection: <A, E, R>(transaction: Effect.Effect<A, E, R>) =>
      wake.commitWithRecovery(
        transaction.pipe(Effect.tap(projectionCommitted)),
      ),
  };
}
