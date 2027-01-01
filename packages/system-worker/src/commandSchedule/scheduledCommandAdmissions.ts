import type { CommandScheduleSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { makeTable, primitives } from '@zerospin/shapes';
import { and, eq } from 'drizzle-orm';

type ISchedule = typeof CommandScheduleSchema.Type;

// Keep the admission address after Chain compaction so every dispatcher can
// acknowledge the same occurrence, even before the command is evaluated.
export const scheduledCommandAdmissionsDbConfig = makeDbConfig({
  tables: {
    scheduledCommandAdmissions: makeTable({
      name: 'scheduledCommandAdmissions',
      shape: {
        key: primitives.text(),
        sourceIndex: primitives.integer(),
        id: primitives.id({ abbreviation: 'cmd' }),
        ownerIndex: primitives.integer(),
      },
      indexes: [
        {
          name: 'scheduledCommandAdmissions_occurrence',
          columns: ['key', 'sourceIndex'],
          unique: true,
        },
      ],
    }),
  },
});

const { scheduledCommandAdmissions } =
  scheduledCommandAdmissionsDbConfig.schema;

export function readScheduledCommandAdmission(
  db: Pick<IDb, 'select'>,
  { key, sourceIndex }: ISchedule,
) {
  return db
    .select({
      id: scheduledCommandAdmissions.id,
      ownerIndex: scheduledCommandAdmissions.ownerIndex,
    })
    .from(scheduledCommandAdmissions)
    .where(
      and(
        eq(scheduledCommandAdmissions.key, key),
        eq(scheduledCommandAdmissions.sourceIndex, sourceIndex),
      ),
    )
    .get();
}

export function recordScheduledCommandAdmission(
  tx: ITx,
  schedule: ISchedule,
  admission: { ownerIndex: number; id: `cmd_${string}` },
) {
  tx.insert(scheduledCommandAdmissions)
    .values({ ...schedule, ...admission })
    .run();
}
