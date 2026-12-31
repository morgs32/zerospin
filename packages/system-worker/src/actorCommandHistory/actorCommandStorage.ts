import {
  HistoryRequestSchema,
  type IAggregateHistoryCommand,
  type IServiceHistoryCommand,
} from '@zerospin/core/commandHistory/CommandHistorySchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { desc, eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { actorCommandHistoryDbConfig } from './actorCommandHistoryDbConfig.js';
import {
  encodeHistoryOutcomeRow,
  restoreHistoryOutcomeRow,
} from './historyOutcomeRow.js';

export type IHistoryCommand = IAggregateHistoryCommand | IServiceHistoryCommand;
export type IHistoryRow<COMMAND> = {
  readonly actorCommandIndex: number;
  readonly command: COMMAND;
};

// These sizes are part of the physical storage layout. Dense positions make
// the Archive address computable without an ever-growing directory.
export const recentCommands = 100;
export const archiveSize = 256;
export const pageBytes = 1024 * 1024;
export const { commands } = actorCommandHistoryDbConfig.schema;
const encodeStoredRow = Schema.encodeUnknownSync(
  actorCommandHistoryDbConfig.tables.commands.codec,
);
export const encodeRow = (row: IHistoryRow<IHistoryCommand>) =>
  encodeStoredRow(encodeHistoryOutcomeRow(row));
const decodeRow = Schema.decodeUnknownSync(
  actorCommandHistoryDbConfig.tables.commands.codec,
);

export function readTip(db: Pick<IDb, 'select'>) {
  return db
    .select({ index: commands.actorCommandIndex })
    .from(commands)
    .orderBy(desc(commands.actorCommandIndex))
    .limit(1)
    .get()?.index;
}

export function readRow<COMMAND extends IHistoryCommand>(
  db: Pick<IDb, 'select'>,
  commandSchema: Schema.Schema<COMMAND>,
  index: number,
) {
  const stored = db
    .select()
    .from(commands)
    .where(eq(commands.actorCommandIndex, index))
    .get();
  if (!stored) throw makeZerospinError('actor-command-history-gap');
  const row = restoreHistoryOutcomeRow(decodeRow(stored));
  return {
    actorCommandIndex: row.actorCommandIndex,
    command: Schema.decodeUnknownSync(Schema.toType(commandSchema))(
      row.command,
    ),
  };
}

/** Both RPCs validate the full destination before activating or writing a Repo. */
export const validateActorCommand = Effect.fn('validateActorCommand')(
  function* <
    KEY extends { actorName: string },
    COMMAND extends IHistoryCommand,
  >(props: {
    sourceKey: KEY;
    key: KEY;
    command: COMMAND;
    keySchema: Schema.Schema<KEY>;
    commandSchema: Schema.Schema<COMMAND>;
  }) {
    const { key, sourceKey, command, keySchema, commandSchema } = props;
    const parsedKey = yield* Schema.decodeUnknownEffect(
      Schema.toType(keySchema),
    )(sourceKey, {
      onExcessProperty: 'error',
    }).pipe(
      mapParseError({
        code: 'actor-command-source-invalid',
        prefix: 'Invalid Actor command source',
      }),
    );
    const parsed = yield* Schema.decodeUnknownEffect(
      Schema.toType(commandSchema),
    )(command, {
      onExcessProperty: 'error',
    }).pipe(
      mapParseError({
        code: 'actor-command-invalid',
        prefix: 'Invalid Actor command',
      }),
    );
    if (
      !isEqual(key, parsedKey) ||
      key.actorName !== parsed.actorName ||
      key.actorName === 'system'
    ) {
      return yield* makeZerospinError('actor-command-source-mismatch');
    }
    return parsed;
  },
);

export const decodeHistoryRequest = (input: unknown) =>
  Schema.decodeUnknownEffect(HistoryRequestSchema)(input, {
    onExcessProperty: 'error',
  }).pipe(
    mapParseError({
      code: 'actor-command-page-invalid',
      prefix: 'Invalid Actor command history page',
    }),
  );

/** Bound memory and RPC payload even when several commands approach the row limit. */
export function readRows<COMMAND extends IHistoryCommand>(props: {
  db: IDb;
  commandSchema: Schema.Schema<COMMAND>;
  first: number;
  through: number;
  limit: number;
}) {
  const { db, commandSchema, first, through, limit } = props;
  const rows: IHistoryRow<COMMAND>[] = [];
  let bytes = 0;
  for (let index = through; index >= first && rows.length < limit; index--) {
    const row = readRow(db, commandSchema, index);
    const size = new TextEncoder().encode(JSON.stringify(row)).byteLength;
    if (rows.length && bytes + size > pageBytes) break;
    rows.push(row);
    bytes += size;
  }
  return { rows, bytes };
}
