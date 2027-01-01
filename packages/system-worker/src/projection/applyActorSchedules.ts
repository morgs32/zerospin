import { encodePayload } from '@zerospin/core/contracts/encodePayload';
import type {
  IAnyContracts,
  IContractRelease,
} from '@zerospin/core/contracts/types';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { and, asc, desc, eq, lte } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import { isEqual } from 'es-toolkit';

import { actorScheduleDbConfig } from './actorScheduleTables.js';

const { actorSchedules } = actorScheduleDbConfig.schema;

export function makeActorScheduleOperations(props: {
  tx: ITx;
  sourceIndex: number;
  contracts: IAnyContracts | undefined;
}) {
  const { tx, sourceIndex, contracts } = props;
  return {
    scheduleCommand: (
      contract: IContractRelease,
      input: {
        key: string;
        at: number;
        payload: unknown;
      },
    ) =>
      Effect.gen(function* () {
        const { key, at, payload } = input;
        if (
          !key ||
          !Number.isSafeInteger(at) ||
          at < 0 ||
          contracts?.[contract.commandName] !== contract
        ) {
          return yield* makeZerospinError('actor-schedule-invalid');
        }
        const encoded = yield* encodePayload(contract, {
          version: contract.version,
          payload,
        });
        const row = {
          key,
          sourceIndex,
          dueAt: at,
          commandName: contract.commandName,
          contractVersion: contract.version,
          payload: encoded,
        };
        tx.insert(actorSchedules)
          .values({ id: JSON.stringify([key]), ...row })
          .onConflictDoUpdate({ target: actorSchedules.id, set: row })
          .run();
      }),
    cancelScheduledCommand: (key: string) =>
      Effect.gen(function* () {
        if (!key) return yield* makeZerospinError('actor-schedule-invalid');
        tx.delete(actorSchedules)
          .where(eq(actorSchedules.id, JSON.stringify([key])))
          .run();
      }),
  };
}

export function retireEvaluatedActorSchedule(props: {
  tx: ITx;
  schedule: {
    actorName: string;
    identity: unknown;
    key: string;
    sourceIndex: number;
  };
  actorName: string;
  identity: unknown;
}) {
  const { tx, schedule, actorName, identity } = props;
  if (schedule.actorName !== actorName || !isEqual(schedule.identity, identity))
    return;
  tx.delete(actorSchedules)
    .where(
      and(
        eq(actorSchedules.key, schedule.key),
        eq(actorSchedules.sourceIndex, schedule.sourceIndex),
      ),
    )
    .run();
}

export const freezeDueSchedule = makeTx('ActorSchedule.freezeDue')(function* (
  tx: ITx,
  now: number,
  retryOnly = false,
) {
  const ready = tx
    .select()
    .from(actorSchedules)
    .where(
      and(eq(actorSchedules.admitted, false), lte(actorSchedules.dueAt, now)),
    )
    .orderBy(
      desc(actorSchedules.offered),
      asc(actorSchedules.dueAt),
      asc(actorSchedules.id),
    )
    .get();
  if (!ready || ready.offered) return ready;
  if (retryOnly) return undefined;
  const frozen = {
    ...ready,
    id: JSON.stringify([ready.key, ready.sourceIndex]),
    offered: true,
  };
  tx.delete(actorSchedules).where(eq(actorSchedules.id, ready.id)).run();
  tx.insert(actorSchedules).values(frozen).run();
  return frozen;
});
