import { expect, it } from '@effect/vitest';
import {
  makeCommandScheduleOperations,
  readDueCommandSchedule,
  retireCommandSchedule,
} from '@zerospin/core/commandSchedule/applyCommandSchedules';
import { commandScheduleDbConfig } from '@zerospin/core/commandSchedule/commandScheduleTables';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import * as Effect from 'effect/Effect';

import { observeReservationExpiryV1 } from '../declarations/contracts/service/observeReservationExpiryV1.js';

it.effect(
  'replaces and cancels pending schedules and retires only the admitted pair',
  () =>
    Effect.gen(function* () {
      const db = yield* makeProvisionedInMemorySqljsDb({
        dbConfig: commandScheduleDbConfig,
      });
      const contract = observeReservationExpiryV1;
      const contracts = { observeReservationExpiry: contract };
      const schedule = makeTx('test.schedule')(function* (
        tx: ITx,
        sourceIndex: number,
        at: number,
      ) {
        yield* makeCommandScheduleOperations({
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
      expect(readDueCommandSchedule(db, 14)).toBeUndefined();
      const offer = readDueCommandSchedule(db, 15);
      expect(offer).toMatchObject({ sourceIndex: 2, dueAt: 15 });

      yield* schedule(db, 3, 20);
      expect(readDueCommandSchedule(db, 20)).toMatchObject({
        sourceIndex: 3,
        dueAt: 20,
      });
      retireCommandSchedule(db, { key: 'digest', sourceIndex: 2 });
      expect(
        db.select().from(commandScheduleDbConfig.schema.commandSchedules).all(),
      ).toMatchObject([{ sourceIndex: 3, dueAt: 20 }]);
      expect(readDueCommandSchedule(db, 19)).toBeUndefined();
      yield* makeTx('test.cancel')(function* (tx: ITx) {
        yield* makeCommandScheduleOperations({
          tx,
          sourceIndex: 4,
          contracts,
        }).cancelScheduledCommand('digest');
      })(db);
      expect(readDueCommandSchedule(db, 20)).toBeUndefined();
    }),
);
