import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { pageBytes } from '../actorCommandHistory/actorCommandStorage.js';

import {
  readActorRow,
  type IActorRow,
  type IActorVersion,
} from './actorRows.js';

export const maxPublicationPageSize = 64;

export const decodeActorPublications = Effect.fn('decodeActorPublications')(
  function* <COMMAND>(props: {
    commandSchema: Schema.Schema<COMMAND>;
    expectedClaims: Readonly<Record<string, unknown>>;
    commands: unknown;
    toRow: (command: COMMAND) => IActorRow;
  }) {
    const { commandSchema, expectedClaims, commands, toRow } = props;
    const decoded = yield* Schema.decodeUnknownEffect(
      Schema.Array(Schema.toType(commandSchema)).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(maxPublicationPageSize),
      ),
    )(commands, { onExcessProperty: 'error' }).pipe(
      mapParseError({
        code: 'exposed-command-invalid',
        prefix: 'Invalid Actor publication',
      }),
    );
    const rows = decoded.map(toRow);
    const first = rows[0]!.ownerIndex;
    for (const [offset, row] of rows.entries()) {
      if (row.ownerIndex !== first + offset) {
        return yield* makeZerospinError('exposed-command-index-gap');
      }
      if (
        row.commandResolution &&
        !isEqual(row.commandResolution.claims, expectedClaims)
      ) {
        return yield* makeZerospinError('node-recovery-caller-mismatch');
      }
    }
    return rows;
  },
);

export const readLocalActorPage = Effect.fn('readLocalActorPage')(function* <
  COMMAND,
>(props: {
  db: IDb;
  version: IActorVersion;
  after: number;
  through: number;
  limit: number;
  fromRow: (row: IActorRow) => COMMAND;
}) {
  const { db, version, after, through, limit, fromRow } = props;
  const commands: COMMAND[] = [];
  let bytes = 0;
  for (let i = after + 1; i <= through && commands.length < limit; i++) {
    const row = readActorRow(db, version, i);
    if (!row) {
      return yield* makeZerospinError('projection-history-command-missing');
    }
    // Read one publication at a time, allowing a single oversized command to progress.
    const command = fromRow(row);
    bytes += new TextEncoder().encode(JSON.stringify(command)).byteLength;
    if (commands.length && bytes > pageBytes) break;
    commands.push(command);
  }
  return commands;
});
