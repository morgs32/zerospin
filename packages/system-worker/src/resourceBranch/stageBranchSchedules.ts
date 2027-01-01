import type { IAnyContracts } from '@zerospin/core/contracts/types';
import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import {
  resourceBranchDbConfig,
  type IBranchScheduleRead,
  type IResourceBranchPage,
} from './resourceBranch.js';

const { stagedBranchSchedules } = resourceBranchDbConfig.schema;

/** Stage one watermark's pending schedules while successor activation is gated. */
export const stageBranchSchedules = Effect.fn('stageBranchSchedules')(
  function* <E, R>(props: {
    db: IDb;
    terminal: IResourceBranchPage;
    contracts?: IAnyContracts;
    read: (
      request: IBranchScheduleRead,
    ) => Effect.Effect<IResourceBranchPage, E, R>;
  }) {
    const { db, terminal, contracts, read } = props;
    const { checkpoint } = terminal;
    if (checkpoint === null) return;
    // A retry starts at the beginning of the pending snapshot. The durable
    // resource cursor still covers the prefix staged by ordinary resource pages.
    db.delete(stagedBranchSchedules).run();
    if (!terminal.hasPendingSchedules) return;

    let afterKey: string | null = null;
    do {
      const page: IResourceBranchPage = yield* read({ checkpoint, afterKey });
      const { schedulePage } = page;
      if (!schedulePage)
        return yield* makeZerospinError('branch-schedule-page-invalid');
      const { rows, next } = schedulePage;
      for (const row of rows) {
        if (
          row.sourceIndex > checkpoint.caughtUpThrough ||
          !contracts ||
          !Object.hasOwn(contracts, row.commandName) ||
          contracts[row.commandName]?.version !== row.contractVersion
        ) {
          return yield* makeZerospinError({
            code: 'branch-schedule-grant-incompatible',
            extra: {
              commandName: row.commandName,
              contractVersion: row.contractVersion,
            },
          });
        }
      }
      if (rows.length)
        db.insert(stagedBranchSchedules)
          .values([...rows])
          .run();
      afterKey = next;
    } while (afterKey !== null);
  },
);
