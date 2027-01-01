import type { ScheduledActorCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { canonicalSessionIdentity } from '@zerospin/core/identity/sameSessionIdentity';
import { sha256 } from '@zerospin/core/utils/sha256';
import { makeZerospinError } from '@zerospin/error';
import { makeTable, primitives } from '@zerospin/shapes';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

type IScheduledCommand = Omit<
  typeof ScheduledActorCommandSchema.Type,
  'id' | 'payload'
> & {
  payload: string;
};

// Retain the occurrence and admission address after Chain compaction. The
// original command owns the payload; this digest checks same-release retries.
export const scheduledActorAdmissionsDbConfig = makeDbConfig({
  tables: {
    scheduledActorAdmissions: makeTable({
      name: 'scheduledActorAdmissions',
      shape: {
        occurrence: primitives.text({ primaryKey: true }),
        ownerVersion: primitives.integer(),
        actorVersion: primitives.integer(),
        commandName: primitives.text(),
        contractVersion: primitives.integer(),
        payloadDigest: primitives.text(),
        id: primitives.id({ abbreviation: 'cmd' }),
        ownerIndex: primitives.integer(),
      },
    }),
  },
});

const { scheduledActorAdmissions } = scheduledActorAdmissionsDbConfig.schema;

function occurrenceKey(schedule: IScheduledCommand['schedule']) {
  const { actorName, identity, key, sourceIndex } = schedule;
  return sha256(
    canonicalSessionIdentity([actorName, identity, key, sourceIndex]),
  );
}

export const readScheduledActorAdmission = Effect.fn(
  'readScheduledActorAdmission',
)(function* (
  db: Pick<IDb, 'select'>,
  command: IScheduledCommand,
  ownerVersion: number,
) {
  const admitted = db
    .select()
    .from(scheduledActorAdmissions)
    .where(
      eq(scheduledActorAdmissions.occurrence, occurrenceKey(command.schedule)),
    )
    .get();
  if (!admitted) return null;
  // A successor can replay the occurrence with its own intention. The original
  // dispatcher must deliver exactly the same command when it retries.
  if (
    admitted.ownerVersion === ownerVersion &&
    (admitted.actorVersion !== command.schedule.actorVersion ||
      admitted.commandName !== command.commandName ||
      admitted.contractVersion !== command.contractVersion ||
      admitted.payloadDigest !== sha256(command.payload))
  ) {
    return yield* makeZerospinError('actor-schedule-admission-conflict');
  }
  return { id: admitted.id, ownerIndex: admitted.ownerIndex };
});

export function recordScheduledActorAdmission(
  tx: ITx,
  command: IScheduledCommand,
  admission: {
    ownerVersion: number;
    ownerIndex: number;
    id: (typeof ScheduledActorCommandSchema.Type)['id'];
  },
) {
  tx.insert(scheduledActorAdmissions)
    .values({
      occurrence: occurrenceKey(command.schedule),
      actorVersion: command.schedule.actorVersion,
      commandName: command.commandName,
      contractVersion: command.contractVersion,
      payloadDigest: sha256(command.payload),
      ...admission,
    })
    .run();
}
