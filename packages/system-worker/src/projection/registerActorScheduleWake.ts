import type { ActorScheduleSchema } from '@zerospin/core/contracts/CommandSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import { isZerospinError, makeZerospinError } from '@zerospin/error';
import { and, asc, desc, eq, lte } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { getCurrentAcceptedSystemSpec } from '../getSystemSpec/getSystemSpec.js';
import type { IWakeRegistry } from '../makeWakeRegistry/makeWakeRegistry.js';

import { actorScheduleDbConfig } from './actorScheduleTables.js';
import { freezeDueSchedule } from './applyActorSchedules.js';

const { actorSchedules } = actorScheduleDbConfig.schema;

type IActorScheduleKey = {
  actorName: string;
  actorVersion: number;
  identity: Readonly<Record<string, unknown>>;
};

type IOwnerRelease =
  | { aggregateName: string; aggregateVersion: number; aggregateId: string }
  | { serviceName: string; serviceVersion: number };

type IScheduledOffer = {
  origin: 'scheduled';
  schedule: typeof ActorScheduleSchema.Type;
  commandName: string;
  contractVersion: number;
  payload: string;
};

/** Keep the immutable offer until an evaluation retires that occurrence. */
export function registerActorScheduleWake<R>(props: {
  db: () => IDb;
  key: IActorScheduleKey & IOwnerRelease;
  wake: IWakeRegistry<R>;
  caughtUp: Effect.Effect<boolean, unknown, R>;
  admit: (offer: IScheduledOffer) => Effect.Effect<unknown, unknown, R>;
}) {
  const { key, wake } = props;
  let dormant = false;
  let wakeGeneration = 0;
  wake.register('actorSchedule', {
    readNextWakeAt() {
      if (dormant) return null;
      const next = props
        .db()
        .select({ dueAt: actorSchedules.dueAt })
        .from(actorSchedules)
        .where(eq(actorSchedules.admitted, false))
        .orderBy(asc(actorSchedules.dueAt))
        .get();
      return next?.dueAt ?? null;
    },
    run: Effect.gen(function* () {
      const now = Date.now();
      if (dormant) return;
      const db = props.db();
      const due = db
        .select({ offered: actorSchedules.offered })
        .from(actorSchedules)
        .where(
          and(
            eq(actorSchedules.admitted, false),
            lte(actorSchedules.dueAt, now),
          ),
        )
        .orderBy(
          desc(actorSchedules.offered),
          asc(actorSchedules.dueAt),
          asc(actorSchedules.id),
        )
        .get();
      if (!due) return;
      const generation = wakeGeneration;
      const spec = yield* getCurrentAcceptedSystemSpec();
      const { actorName, actorVersion, identity } = key;
      const designated =
        'aggregateName' in key
          ? spec.aggregates[key.aggregateName]?.scheduleDispatchers?.[
              actorName
            ] === key.aggregateVersion
          : spec.services[key.serviceName]?.scheduleDispatchers?.[actorName] ===
            key.serviceVersion;
      if (!designated) {
        if (generation === wakeGeneration) dormant = true;
        return;
      }
      if (!due.offered && !(yield* props.caughtUp)) {
        return yield* makeZerospinError('actor-schedule-replay-pending');
      }
      const row = yield* freezeDueSchedule(db, now, due.offered).pipe(
        wake.commitWithRecovery,
      );
      if (!row) return;
      const { id, commandName, contractVersion, payload } = row;
      const accepted = yield* props
        .admit({
          origin: 'scheduled',
          schedule: {
            actorName,
            actorVersion,
            identity,
            key: row.key,
            sourceIndex: row.sourceIndex,
          },
          commandName,
          contractVersion,
          payload,
        })
        .pipe(
          Effect.as(true),
          Effect.catch(error => {
            if (
              !isZerospinError(error) ||
              (error.code !== 'actor-schedule-dispatcher-inactive' &&
                error.code !== 'owner-release-retired')
            )
              return Effect.fail(error);
            if (generation === wakeGeneration) dormant = true;
            return Effect.succeed(false);
          }),
        );
      if (!accepted) return;
      db.update(actorSchedules)
        .set({ admitted: true })
        .where(eq(actorSchedules.id, id))
        .run();
    }),
  });
  return Effect.sync(() => {
    wakeGeneration++;
    dormant = false;
  }).pipe(Effect.andThen(() => wake.reconcile()));
}
