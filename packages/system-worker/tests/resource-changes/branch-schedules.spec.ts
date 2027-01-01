import { expect, it } from '@effect/vitest';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import { Cause, Effect, Exit } from 'effect';

import {
  importBranchPage,
  readBranchImport,
} from '../../src/resourceBranch/importBranchPage.js';
import { readResourceChangePage } from '../../src/resourceBranch/readResourceChangePage.js';
import { stageBranchSchedules } from '../../src/resourceBranch/stageBranchSchedules.js';
import { serviceVersionRepoDbConfig } from '../../src/ServiceVersionRepo/serviceVersionRepoDbConfig.js';
import { createReservationV1 } from '../declarations/contracts/createReservationV1.js';

it.effect(
  'branches pending schedules at the resource checkpoint and refuses drift or incompatible grants',
  () =>
    Effect.gen(function* () {
      const source = yield* openHarnessDb(serviceVersionRepoDbConfig);
      const successor = yield* openHarnessDb(serviceVersionRepoDbConfig);
      const { materializationHead, commandSchedules, stagedBranchSchedules } =
        serviceVersionRepoDbConfig.schema;
      const rows = yield* Effect.forEach(
        Array.from({ length: 65 }, (_, index) => ({
          key: String(index).padStart(2, '0'),
          sourceIndex: 1,
          dueAt: 50,
          commandName: 'createReservation',
          contractVersion: 1,
          payload: { reservationId: 'rsv_one', expiresAt: 50 },
        })),
        row =>
          serviceVersionRepoDbConfig.tables.commandSchedules.encodeRow(row),
      );
      source
        .insert(materializationHead)
        .values({
          singletonId: 1,
          serviceIndex: 1,
          dispositionChainHash: 'hash-1',
        })
        .run();
      source.insert(commandSchedules).values(rows).run();
      const read = (request?: Parameters<typeof readResourceChangePage>[5]) =>
        readResourceChangePage(
          source,
          {},
          null,
          {
            table: materializationHead,
            index: materializationHead.serviceIndex,
            genesisHash: () => 'genesis',
          },
          () => {},
          request,
          true,
        );

      const former = read();
      expect(former.hasPendingSchedules).toBe(true);
      const interrupted = yield* Effect.exit(
        stageBranchSchedules({
          db: successor,
          terminal: former,
          contracts: { createReservation: createReservationV1 },
          read: request =>
            Effect.try({
              try() {
                const page = read(request);
                if (request.afterKey === null) {
                  expect(page.schedulePage?.rows).toHaveLength(64);
                  source
                    .update(materializationHead)
                    .set({ serviceIndex: 2, dispositionChainHash: 'hash-2' })
                    .run();
                  source.update(commandSchedules).set({ dueAt: 60 }).run();
                }
                return page;
              },
              catch: error => error,
            }),
        }),
      );
      expect(
        Exit.isFailure(interrupted) && Cause.squash(interrupted.cause),
      ).toMatchObject({ code: 'branch-schedule-checkpoint-changed' });
      expect(successor.select().from(stagedBranchSchedules).all()).toHaveLength(
        64,
      );
      expect(readBranchImport(successor).checkpoint).toBeNull();

      const terminal = read();
      const rejected = yield* Effect.exit(
        stageBranchSchedules({
          db: successor,
          terminal,
          read: request => Effect.sync(() => read(request)),
        }),
      );
      expect(
        Exit.isFailure(rejected) && Cause.squash(rejected.cause),
      ).toMatchObject({ code: 'branch-schedule-grant-incompatible' });
      expect(readBranchImport(successor).checkpoint).toBeNull();
      expect(successor.select().from(commandSchedules).all()).toEqual([]);

      yield* stageBranchSchedules({
        db: successor,
        terminal,
        contracts: { createReservation: createReservationV1 },
        read: request => Effect.sync(() => read(request)),
      });
      expect(successor.select().from(commandSchedules).all()).toEqual([]);
      importBranchPage(
        successor,
        {},
        null,
        terminal,
        materializationHead.serviceIndex,
      );
      expect(readBranchImport(successor).checkpoint).toEqual(
        terminal.checkpoint,
      );
      expect(successor.select().from(stagedBranchSchedules).all()).toEqual([]);
      expect(successor.select().from(commandSchedules).all()).toEqual(
        rows.map(row => ({ ...row, dueAt: 60 })),
      );
    }),
);
