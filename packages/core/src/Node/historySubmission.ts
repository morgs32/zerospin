import { PublicFailureSchema } from '@zerospin/error';
import { and, gt, inArray, isNotNull, or, sql } from 'drizzle-orm';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';
import * as Schema from 'effect/Schema';

import type { IAggregateNodeTables } from '../AggregateNode/aggregateNodeTables.ts';
import type { ICommandHistoryEntry } from '../commandHistory/types.ts';
import { StagingOutcomeSchema } from '../contracts/StagingOutcomeSchema.ts';
import type { IServiceNodeTables } from '../ServiceNode/serviceNodeTables.ts';

import type { INodeStream } from './types.ts';

const payload = Schema.fromJsonString(Schema.Json);

/** The original supplies staging evidence only. Omit producer coordinates and claims from the Session projection. */
export function historySubmission(
  original: INodeStream['command'],
  failure: typeof PublicFailureSchema.Type | null,
): ICommandHistoryEntry {
  const {
    id,
    sessionId,
    sessionIndex,
    commandName,
    contractVersion,
    actorName,
    actorVersion,
  } = original;
  return {
    id,
    sessionId,
    sessionIndex,
    commandName,
    contractVersion,
    actorName,
    actorVersion,
    actorCommandIndex: null,
    payload: Schema.decodeSync(payload)(original.payload),
    stagingOutcome: Schema.decodeSync(StagingOutcomeSchema)(
      original.stagingOutcome,
    ),
    outcome:
      failure === null
        ? null
        : {
            phase: 'admission',
            _tag: 'Failure',
            failure: Schema.decodeSync(PublicFailureSchema)(failure),
          },
  };
}

type IJournal =
  | IAggregateNodeTables['commands']
  | IServiceNodeTables['commands'];

/** Include the page's originals and selected finals still awaiting private publication. */
export function historyOriginals(
  db: SqliteRemoteDatabase,
  journal: IJournal,
  finalIndex:
    | IAggregateNodeTables['commands']['aggregateIndex']
    | IServiceNodeTables['commands']['serviceIndex'],
  page: { ids: readonly string[]; after?: number },
) {
  return and(
    isNotNull(journal.pushIndex),
    or(
      inArray(sql<string>`${journal.id}`, [...page.ids]),
      page.after === undefined
        ? undefined
        : inArray(
            journal.id,
            db
              .select({ id: journal.id })
              .from(journal)
              .where(gt(finalIndex, page.after)),
          ),
    ),
  );
}
