import { expect, it } from '@effect/vitest';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import * as Effect from 'effect/Effect';

import { actorScheduleDbConfig } from '../../src/projection/actorScheduleTables.js';
import {
  freezeDueSchedule,
  makeActorScheduleOperations,
  retireEvaluatedActorSchedule,
} from '../../src/projection/applyActorSchedules.js';
import { observeReservationExpiryV1 } from '../declarations/contracts/service/observeReservationExpiryV1.js';

it.effect(
  'replaces and cancels pending schedules while an older offer waits for evaluation',
  () =>
    Effect.gen(function* () {
      const db = yield* makeProvisionedInMemorySqljsDb({
        dbConfig: actorScheduleDbConfig,
      });
      const contract = observeReservationExpiryV1;
      const contracts = { observeReservationExpiry: contract };
      const schedule = makeTx('test.schedule')(function* (
        tx: ITx,
        sourceIndex: number,
        at: number,
      ) {
        yield* makeActorScheduleOperations({
          tx,
          sourceIndex,
          contracts,
        }).scheduleCommand(contract, {
          key: 'digest',
          at,
          payload: { resourceId: 'rsv_one', dueAt: at },
        });
      });
      yield* schedule(db, 1, 10);
      yield* schedule(db, 2, 15);
      expect(yield* freezeDueSchedule(db, 14)).toBeUndefined();
      const offer = yield* freezeDueSchedule(db, 15);
      expect(offer).toMatchObject({ sourceIndex: 2, dueAt: 15, offered: true });

      yield* schedule(db, 3, 20);
      expect(yield* freezeDueSchedule(db, 20)).toEqual(offer);
      const actorName = 'member';
      const identity = { userId: 'bob' };
      db.transaction(tx =>
        retireEvaluatedActorSchedule({
          tx,
          actorName,
          identity,
          schedule: { actorName, identity, key: 'digest', sourceIndex: 2 },
        }),
      );
      expect(
        db.select().from(actorScheduleDbConfig.schema.actorSchedules).all(),
      ).toMatchObject([{ sourceIndex: 3, dueAt: 20, offered: false }]);
      expect(yield* freezeDueSchedule(db, 19)).toBeUndefined();
      yield* makeTx('test.cancel')(function* (tx: ITx) {
        yield* makeActorScheduleOperations({
          tx,
          sourceIndex: 4,
          contracts,
        }).cancelScheduledCommand('digest');
      })(db);
      expect(yield* freezeDueSchedule(db, 20)).toBeUndefined();
    }),
);
